/**
 * Queueing prompts and following them to the end.
 *
 * Queueing is safe to retry. Every workflow is sent with a prompt id (the
 * caller's, or a fresh UUID). When `POST /api/prompt` fails in transit, so that
 * ComfyUI may or may not have queued it, the id is looked up in the queue
 * and history, and the workflow posted once more only when it is in neither.
 * `queuePrompt` looks a caller's id up before the first post too, so a
 * caller who retries with the same id queues the workflow once. Calls at once
 * with one id take turns from that look to the end of the post, so the second
 * finds the prompt the first queued. Two processes on one ComfyUI cannot take
 * turns, and ComfyUI has no "queue unless it is there", so they can still
 * queue an id twice.
 *
 * `run` looks a caller's id up the same way, and follows the prompt ComfyUI
 * has with it: a queued or running one from its place in the queue, a
 * finished one to how it ended. One that was interrupted is queued again
 * under the same id, since a run that stops early interrupts its own prompt
 * and its retry means to run it; one that failed stays failed, so running it
 * again needs a new id. The workflow is made (a template's files uploaded)
 * only when it is queued.
 *
 * A stream follows a prompt from the WebSocket events ComfyUI sends to this
 * connection's client id, and decides how it ended from `GET /api/history`,
 * which ComfyUI writes before it reports the prompt finished. It checks on
 * the prompt whenever the queue changes, the socket reconnects, or
 * `checkAfter` passes without news of the prompt, so a prompt whose events
 * were missed, or whose socket stays down, still ends; and one that left the
 * queue without reaching the history fails the stream with `PromptNotFound`.
 * A check ComfyUI does not answer (or answers that it cannot yet) is let go
 * until ComfyUI has gone `unreachableAfter` without answering; the stream then
 * fails with that check's error. Time in which the program stood still does not
 * count, so a run outlives a laptop's sleep.
 *
 * When a `run` stream stops before its prompt ends (interrupted, taken from,
 * or failed), the prompt is taken off the queue, or interrupted if it already
 * runs, under three rules:
 *
 * - Only a prompt the run posted is cancelled, and only from the post on:
 *   not one it found under the caller's id (another client's, or another
 *   run's), and not while it was still looking the id up.
 * - A stream that failed because ComfyUI stopped answering, or stopped
 *   because its caller went away (`CallerGone`), leaves its prompt on the
 *   server when the caller can find it again: by the caller's own id, or the
 *   id `Queued` reported. A `run` with that id follows it to its end.
 * - Otherwise the prompt is cancelled, so none is left that nobody can find.
 *
 * A prompt `watch` follows is left alone.
 */
import {
  Array,
  type Cause,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  PubSub,
  Queue,
  Ref,
  Result,
  Schema,
  Stream
} from "effect"
import { HttpBody, HttpClientResponse } from "effect/http"
import { ComfyConnection } from "../ComfyConnection.ts"
import { ServerEvent } from "../ComfyEvents.ts"
import {
  HistoryEntry,
  type JobDetail,
  type JobSortBy,
  type JobsPage,
  type JobStatus,
  PromptId,
  type Queue as ComfyQueue,
  QueueEntry,
  type Queued,
  RunEvent,
  type SortOrder
} from "../ComfySchema.ts"
import {
  ComfyRequestError,
  PromptNotFound,
  type PromptValidationError,
  type RunFailed,
  type RunInterrupted
} from "../ComfyError.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { type Followed, finish, isLast, react, Reaction, type Step } from "./follow.ts"
import { makeGate } from "./gate.ts"
import {
  ComfyHttp,
  decodeJson,
  errorByStatus,
  isOutcomeUnknown,
  isTransient,
  pathPart,
  requestError,
  unreachable
} from "./http.ts"
import { ifRunning } from "./ifRunning.ts"
import { PreviewStore } from "./previews.ts"
import { secureRandom } from "./random.ts"
import * as Wire from "./wire.ts"

/**
 * A workflow to queue. `outputs` are node ids to run, with what they depend
 * on, instead of every output node.
 */
export interface Queueing {
  readonly workflow: ApiWorkflow
  readonly front?: boolean | undefined
  readonly promptId?: PromptId | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
  readonly queueNumber?: number | undefined
  readonly extraData?: Readonly<Record<string, unknown>> | undefined
  readonly workflowMetadata?: Readonly<Record<string, string>> | undefined
}

/**
 * A workflow to queue and follow; `previews` asks for live preview images, and
 * `withWorkflow` for the workflow in the `Queued` event, when this run queues it.
 * `prompt` runs only when the workflow is to be queued, not when ComfyUI
 * already has the caller's prompt id, so a retry uploads no file again.
 */
export interface Running<E> extends Omit<Queueing, "workflow" | "extraData"> {
  readonly prompt: Effect.Effect<Pick<Queueing, "workflow" | "extraData">, E>
  readonly previews?: boolean | undefined
  readonly withWorkflow?: boolean | undefined
}

/** How following a prompt can fail. */
export type FollowError = ComfyRequestError | PromptNotFound | RunFailed | RunInterrupted

/** Filters and pagination options for `GET /api/jobs`. */
export interface ListJobsOptions {
  readonly status?: ReadonlyArray<JobStatus> | undefined
  readonly workflowId?: string | undefined
  readonly sortBy?: JobSortBy | undefined
  readonly sortOrder?: SortOrder | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
}

/** Queueing and following prompts. */
export class Prompts extends Context.Service<
  Prompts,
  {
    readonly queue: Effect.Effect<ComfyQueue, ComfyRequestError>
    readonly history: (options: {
      readonly promptId?: PromptId | undefined
      readonly maxItems?: number | undefined
    }) => Effect.Effect<ReadonlyArray<HistoryEntry>, ComfyRequestError>
    readonly listJobs: (options: ListJobsOptions) => Effect.Effect<JobsPage, ComfyRequestError>
    readonly getJob: (promptId: PromptId) => Effect.Effect<JobDetail, PromptNotFound | ComfyRequestError>
    readonly queuePrompt: (queueing: Queueing) => Effect.Effect<Queued, ComfyRequestError | PromptValidationError>
    readonly run: <E>(running: Running<E>) => Stream.Stream<RunEvent, E | PromptValidationError | FollowError>
    readonly watch: (watching: {
      readonly promptId: PromptId
      readonly previews?: boolean | undefined
    }) => Stream.Stream<RunEvent, FollowError>
    /** The queue now, after every change, and whenever `checkAfter` passes without a read. */
    readonly queueStatus: Stream.Stream<ComfyQueue, ComfyRequestError>
  }
>()("effect-comfy/internal/Prompts") {}

/**
 * Whether a `run` stream stopped because its caller went away, not because
 * the caller stopped it. Such a stop counts as ComfyUI going away does: the
 * prompt is left when the caller can find it again. In this process nothing
 * tells the two apart, so every stop is the caller's; `ComfyHost` provides
 * one for its RPC server, which marks the interrupts its clients send.
 */
export const CallerGone = Context.Reference<(cause: Cause.Cause<unknown>) => boolean>(
  "effect-comfy/internal/CallerGone",
  {
    defaultValue: () => () => false
  }
)

/**
 * Whether validation reports (a rejection's `nodeErrors` and `extraInfo`, a
 * `Queued`'s `nodeErrors`), jobs and custom nodes' messages keep their Python
 * `traceback` entries. `ComfyHost` turns it off: tracebacks carry server file paths that
 * the host's callers must not learn, while error types, messages, details and
 * input names stay.
 */
export const KeepTracebacks = Context.Reference<boolean>("effect-comfy/internal/KeepTracebacks", {
  defaultValue: () => true
})

// How long cancelling a prompt may take before it is given up, so a stream
// over a ComfyUI that stopped answering still ends.
const cancelTimeout = Duration.seconds(10)

const holds = (entries: ReadonlyArray<QueueEntry>, promptId: PromptId): boolean =>
  Array.some(entries, (entry) => entry.promptId === promptId)

// A step is a result: an event, or how the run failed.
const toEvents = <E>(steps: Stream.Stream<Step, E>): Stream.Stream<RunEvent, E | RunFailed | RunInterrupted> =>
  Stream.mapEffect(steps, (step) => Effect.fromResult(step))

const drain = (subscription: PubSub.Subscription<ServerEvent>) => PubSub.takeUpTo(subscription, Number.MAX_SAFE_INTEGER)

type Place = Data.TaggedEnum<{
  Queued: { readonly entry: Queued; readonly own: boolean; readonly workflow?: ApiWorkflow | undefined }
  Finished: { readonly entry: HistoryEntry }
}>

const Place = Data.taggedEnum<Place>()

const entryOf = (place: Place): QueueEntry =>
  Place.$match(place, {
    Queued: ({ entry }) => entry,
    Finished: ({ entry }) => QueueEntry.make({ promptId: entry.promptId, queueNumber: entry.queueNumber })
  })

const wasInterrupted = (place: Place): boolean =>
  Place.$is("Finished")(place) && HistoryEntry.guards.Interrupted(place.entry)

// The steps a batch's reactions emit, stopping at the first step that ends
// the prompt.
const emittedSteps = (reactions: ReadonlyArray<Reaction>): ReadonlyArray<Step> => {
  const steps: Array<Step> = []
  for (const reaction of reactions) {
    if (Reaction.$is("Emit")(reaction)) {
      steps.push(reaction.step)
      if (isLast(reaction.step)) {
        break
      }
    }
  }
  return steps
}

// The steps of events that came before a prompt's end was found: their end,
// and any check they ask for, give way to the end already found.
const stepsBefore = (prompt: Followed, events: ReadonlyArray<ServerEvent>): ReadonlyArray<Step> =>
  Array.flatMap(events, (event) => {
    const reaction = react(prompt, event)
    return Reaction.$is("Emit")(reaction) && !isLast(reaction.step) ? [reaction.step] : []
  })

// ComfyUI did not answer, or answered that it could not yet: a later try may succeed.
const isRequestError = Schema.is(ComfyRequestError)
const isUnanswered = (error: unknown): error is ComfyRequestError => isRequestError(error) && isTransient(error)

const changesQueue = ServerEvent.isAnyOf(["Status", "Connected"])

// A reading of the monotonic clock, so a change of the wall clock moves no deadline.
const now = Effect.map(Clock.monotonicTimeNanos, (nanos) => Duration.nanos(nanos))

/** Needs the connection the prompts are queued and followed through. */
export const layer: Layer.Layer<Prompts, never, ComfyConnection | ComfyHttp> = Layer.effect(
  Prompts,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson, postJson, raw } = yield* ComfyHttp
    const random = yield* secureRandom
    const previewStore = yield* Effect.serviceOption(PreviewStore)
    const { checkAfter, unreachableAfter } = connection
    const promptGate = yield* makeGate<PromptId>()

    const recordPreviews = (batch: ReadonlyArray<ServerEvent>): Effect.Effect<void> =>
      Option.match(previewStore, {
        onNone: () => Effect.void,
        onSome: (store) =>
          Effect.forEach(
            Array.filter(batch, (event) => ServerEvent.guards.Preview(event)),
            (event) => store.record(event.promptId, { format: event.format, image: event.image }),
            { discard: true }
          )
      })

    const rawQueue = getJson("/api/queue", Wire.RawQueue)
    const historyOf = (promptId: PromptId) => getJson(`/api/history/${pathPart(promptId)}`, Wire.RawHistory)
    const finished = (promptId: PromptId) =>
      Effect.map(historyOf(promptId), (history) => Wire.historyEntry(history, promptId))

    // Where a prompt id is queued, if anywhere, and whether this connection queued it.
    const queued = (promptId: PromptId) =>
      Effect.map(rawQueue, (queue) =>
        Option.map(Wire.findItem(queue, promptId), ({ entry, item }) => ({
          entry,
          own: Wire.queuedBy(item, connection.clientId)
        }))
      )

    // Queue first, then history: ComfyUI moves a prompt from one to the other
    // atomically. `earlier` is the number of a run of this id that is not the
    // one looked for, which the history keeps until the new run ends.
    const locate = Effect.fnUntraced(function* (promptId: PromptId, earlier?: number) {
      const inQueue = yield* queued(promptId)
      if (Option.isSome(inQueue)) {
        return Option.some<Place>(Place.Queued(inQueue.value))
      }
      const entry = Option.filter(yield* finished(promptId), (found) => found.queueNumber !== earlier)
      return Option.map(entry, (found): Place => Place.Finished({ entry: found }))
    })

    // The prompt's place, if ComfyUI has it: queued, or already in the history.
    const lookUp = (promptId: PromptId, earlier?: number) =>
      Effect.map(locate(promptId, earlier), (found) => Option.map(found, (place) => entryOf(place)))

    const post = Effect.fnUntraced(function* (body: {
      readonly prompt: ApiWorkflow
      readonly front: boolean | undefined
      readonly prompt_id: PromptId
      readonly client_id: string
      readonly partial_execution_targets: ReadonlyArray<string> | undefined
      readonly number: number | undefined
      readonly extra_data: Readonly<Record<string, unknown>> | undefined
      readonly workflow_metadata: Readonly<Record<string, string>> | undefined
    }) {
      const keepTracebacks = yield* KeepTracebacks
      const response = yield* raw.post("/api/prompt", { body: HttpBody.jsonUnsafe(body) })
      return yield* HttpClientResponse.matchStatus(response, {
        400: (rejected) =>
          Effect.flatMap(decodeJson(rejected, Wire.PromptRejected), (rejection) =>
            Effect.fail(Wire.toRejection(rejection, keepTracebacks))
          ),
        orElse: (answer) =>
          Effect.flatMap(HttpClientResponse.filterStatusOk(answer), (accepted) =>
            Effect.map(decodeJson(accepted, Wire.PromptAccepted), (read) => Wire.toQueued(read, keepTracebacks))
          )
      })
    })

    const queueAs = Effect.fnUntraced(function* (promptId: PromptId, queueing: Queueing, earlier?: number) {
      const body = {
        prompt: queueing.workflow,
        front: queueing.front,
        prompt_id: promptId,
        // Prompt events go only to the socket with this client id.
        client_id: connection.clientId,
        partial_execution_targets: queueing.outputs,
        number: queueing.queueNumber,
        extra_data: queueing.extraData,
        workflow_metadata: queueing.workflowMetadata
      }
      // A ComfyUI that ended with the prompt knows nothing of it, and one that is
      // started in its place would be given it a second time.
      const retry = ifRunning(
        Effect.flatMap(lookUp(promptId, earlier), (found) =>
          Option.isSome(found)
            ? Effect.succeed(found.value)
            : post(body).pipe(Effect.catchTag("HttpClientError", (error) => requestError(error)))
        )
      )
      return yield* post(body).pipe(
        Effect.catchTag("HttpClientError", (error) => (isOutcomeUnknown(error) ? retry : requestError(error)))
      )
    })

    const newPromptId = Effect.map(random.uuidV4(), (uuid) => PromptId.make(uuid))

    // Waits while another call queues the caller's own id. A new id is nobody else's.
    const takeTurn = (promptId: PromptId | undefined) =>
      promptId === undefined ? Effect.succeed(Effect.void) : promptGate(promptId)

    // A caller's own id may be its retry of a call whose answer was lost, and
    // ComfyUI queues a prompt id it already has a second time, so it is looked
    // up before the first post.
    const queuePrompt = Effect.fn("Prompts.queuePrompt")(function* (queueing: Queueing) {
      if (queueing.promptId === undefined) {
        return yield* queueAs(yield* newPromptId, queueing)
      }
      yield* Effect.asVoid(takeTurn(queueing.promptId))
      const found = yield* lookUp(queueing.promptId)
      return Option.isSome(found) ? found.value : yield* queueAs(queueing.promptId, queueing)
    }, Effect.scoped)

    const queue = Effect.map(rawQueue, (answer) => Wire.toQueue(answer))

    // Takes a prompt off the queue, or interrupts it if it runs. Interrupting
    // only a prompt seen running keeps an older ComfyUI, which ignores the id
    // and interrupts whatever runs, off other prompts.
    const cancel = (promptId: PromptId) =>
      Effect.gen(function* () {
        const before = yield* queue
        if (holds(before.pending, promptId)) {
          yield* postJson("/api/queue", { delete: [promptId] })
        }
        // It may have started between the read and the delete.
        const after = holds(before.pending, promptId) ? yield* queue : before
        if (holds(after.running, promptId)) {
          yield* postJson("/api/interrupt", { prompt_id: promptId })
        }
      }).pipe(
        ifRunning,
        Effect.interruptible,
        Effect.timeout(cancelTimeout),
        Effect.ignore({ log: "Warn", message: `Could not cancel the prompt ${promptId}` })
      )

    // Later than a busy machine explains.
    const isLate = (time: Duration.Duration, due: Duration.Duration) =>
      Duration.isGreaterThan(Duration.subtract(time, due), checkAfter)

    // The checks of one stream. A check ComfyUI does not answer, or answers
    // that it cannot yet, gives `unanswered`, until ComfyUI has gone
    // `unreachableAfter` without being heard from (an event or an answered
    // check); the check then fails with its error. Once checks start failing,
    // events no longer count, so a proxy that passes the socket but fails
    // every request still fails the stream. A check gets only the time left,
    // so one that is never answered fails it too.
    //
    // Only time in which ComfyUI is asked counts. When the program stands still
    // (a laptop sleeps, a browser freezes the tab), nobody asks, though its
    // clock may go on. Nor does anyone while the prompt's own events put the
    // next check off. ComfyUI may have been there all along, so it is asked
    // again after either, and has `unreachableAfter` anew to answer.
    const makeChecks = Effect.gen(function* () {
      const heard = yield* Ref.make(yield* now)
      // Since when ComfyUI has gone unheard, counted from before the first
      // check that failed, and when and how the last one did.
      const failing = yield* Ref.make(
        Option.none<{
          readonly since: Duration.Duration
          readonly at: Duration.Duration
          readonly error: ComfyRequestError
        }>()
      )
      const hear = Effect.flatMap(now, (time) => Ref.set(heard, time))
      const attempt = Effect.fnUntraced(function* <A, E>(check: Effect.Effect<A, E>, unanswered: A) {
        const started = yield* now
        const lastHeard = yield* Ref.get(heard)
        const failed = Option.filter(
          yield* Ref.get(failing),
          ({ at }) => !isLate(started, Duration.sum(at, checkAfter))
        )
        const since = Option.match(failed, {
          onNone: () => Duration.max(lastHeard, Duration.subtract(started, checkAfter)),
          onSome: (last) => last.since
        })
        const left = Duration.subtract(Duration.sum(since, unreachableAfter), started)
        if (Option.isSome(failed) && !Duration.isPositive(left)) {
          return yield* failed.value.error
        }
        const result = yield* Effect.result(
          Effect.timeoutOrElse(ifRunning(check), { duration: left, orElse: () => Effect.fail(unreachable()) })
        )
        if (Result.isSuccess(result)) {
          yield* Ref.set(failing, Option.none())
          yield* hear
          return result.success
        }
        const error = result.failure
        const at = yield* now
        // The program stood still while it waited, so an answer could not reach it.
        const stoodStill = isLate(at, Duration.sum(started, left))
        const isOver = !stoodStill && !Duration.isLessThan(Duration.subtract(at, since), unreachableAfter)
        if (!isUnanswered(error) || isOver) {
          return yield* Effect.fail(error)
        }
        yield* Ref.set(failing, Option.some({ since: stoodStill ? at : since, at, error }))
        return unanswered
      })
      return { hear, attempt }
    })

    // The steps of the prompt's events; the last is how it ended. Events pass
    // through a queue: a take from it that the timeout interrupts consumes
    // nothing, where one from the subscription would lose its events. Each
    // take holds everything buffered, and a recheck any of it asks for checks
    // once, after the steps of the rest. `number` tells this run of the prompt
    // from an earlier one under the same id, which the history keeps until
    // this one ends.
    const follow = (
      subscription: PubSub.Subscription<ServerEvent>,
      prompt: Followed,
      number: number
    ): Stream.Stream<Step, ComfyRequestError | PromptNotFound> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const events = yield* Stream.toQueue(Stream.fromSubscription(subscription), { capacity: "unbounded" })
          const checks = yield* makeChecks
          // When the prompt is checked on, unless news of it comes first.
          const due = yield* Ref.make(Duration.sum(yield* now, checkAfter))
          const postpone = Effect.flatMap(now, (time) => Ref.set(due, Duration.sum(time, checkAfter)))

          const ended = Effect.map(finished(prompt.promptId), (entry) =>
            Option.map(
              Option.filter(entry, (found) => found.queueNumber === number),
              (found) => finish(found)
            )
          )
          // How the prompt ended, if it has. One still in the queue has not;
          // one in neither the queue nor the history was taken off the queue,
          // or ComfyUI restarted without it. The history is read again after
          // the queue, since ComfyUI may have moved the prompt from one to the
          // other in between.
          const ending = Effect.gen(function* () {
            const first = yield* ended
            if (Option.isSome(first) || Option.isSome(yield* queued(prompt.promptId))) {
              return first
            }
            const again = yield* ended
            return Option.isSome(again) ? again : yield* new PromptNotFound({ promptId: prompt.promptId })
          })
          // Events taken while a check found the end were sent before it:
          // ComfyUI sends a node's output, then writes the history.
          const check = Effect.gen(function* () {
            const end = yield* checks.attempt(ending, Option.none<Step>())
            if (Option.isNone(end)) {
              return []
            }
            return Array.append(stepsBefore(prompt, yield* Queue.clear(events)), end.value)
          }).pipe(Effect.ensuring(postpone))

          const reactTo = Effect.fnUntraced(function* (batch: ReadonlyArray<ServerEvent>) {
            yield* checks.hear
            yield* recordPreviews(batch)
            const reactions = Array.map(batch, (event) => react(prompt, event))
            // Emit every step in the batch first, stopping at the first that
            // ends the prompt. Any check the batch asked for (`executing` with
            // no node, a reconnect, or a status change) runs at most once after
            // them, and never once a step already ended the prompt.
            const steps = emittedSteps(reactions)
            if (Array.isReadonlyArrayNonEmpty(steps)) {
              yield* postpone
            }
            const needsCheck =
              Array.some(reactions, (reaction) => Reaction.$is("Check")(reaction)) &&
              !Array.some(steps, (step) => isLast(step))
            return needsCheck ? Array.appendAll(steps, yield* check) : steps
          })

          // The events that came before the check is due, or by then.
          const take = Effect.gen(function* () {
            const wait = Duration.subtract(yield* Ref.get(due), yield* now)
            return Duration.isPositive(wait)
              ? Option.getOrElse(yield* Effect.timeoutOption(Queue.takeAll(events), wait), () => [])
              : yield* Queue.clear(events)
          })

          const next = Effect.gen(function* () {
            const batch = yield* take
            const steps = Array.isReadonlyArrayNonEmpty(batch) ? yield* reactTo(batch) : []
            const overdue = Duration.isGreaterThanOrEqualTo(yield* now, yield* Ref.get(due))
            return overdue && !Array.some(steps, (step) => isLast(step)) ? Array.appendAll(steps, yield* check) : steps
          })

          return Stream.fromEffectRepeat(next).pipe(
            Stream.flattenIterable,
            Stream.takeUntil((step) => isLast(step))
          )
        })
      )

    // Follows a prompt ComfyUI has: a queued one from its place in the queue
    // to its end, a finished one to how it ended. `ended` runs once the
    // prompt is over.
    const followFrom = (
      subscription: PubSub.Subscription<ServerEvent>,
      place: Place,
      previews: boolean,
      ended: Effect.Effect<void>
    ): Stream.Stream<RunEvent, FollowError> =>
      Place.$match(place, {
        Queued: ({ entry, own, workflow }) =>
          follow(subscription, { promptId: entry.promptId, previews, own }, entry.queueNumber).pipe(
            Stream.tap((step) => (isLast(step) ? ended : Effect.void)),
            toEvents,
            Stream.prepend([RunEvent.cases.Queued.make({ ...entry, ...(workflow === undefined ? {} : { workflow }) })])
          ),
        Finished: ({ entry }) => Stream.fromEffect(Effect.andThen(ended, Effect.fromResult(finish(entry))))
      })

    // The prompt ComfyUI has with the caller's id, if it may be followed, or
    // else the one this run queues, made and posted after `posting` runs.
    const placeOf = Effect.fnUntraced(function* <E>(
      promptId: PromptId,
      running: Running<E>,
      posting: Effect.Effect<void>
    ) {
      const found = running.promptId === undefined ? Option.none<Place>() : yield* locate(promptId)
      if (Option.isSome(found) && !wasInterrupted(found.value)) {
        return found.value
      }
      const prompt = yield* running.prompt
      yield* posting
      const earlier = Option.getOrUndefined(Option.map(found, (place) => entryOf(place).queueNumber))
      return Place.Queued({
        entry: yield* queueAs(promptId, { ...running, ...prompt }, earlier),
        own: true,
        workflow: running.withWorkflow === true ? prompt.workflow : undefined
      })
    })

    const run = <E>(running: Running<E>): Stream.Stream<RunEvent, E | PromptValidationError | FollowError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Taken before the finalizer below is added, so a run stopped during
          // its post cancels the prompt before the next one looks the id up.
          const endTurn = yield* takeTurn(running.promptId)
          // Subscribe before queueing, so no event is missed, and drop what
          // came before: the queue and history read after it are newer.
          const subscription = yield* connection.events
          yield* drain(subscription)
          const promptId = running.promptId ?? (yield* newPromptId)
          const callerGone = yield* CallerGone
          // Whether stopping the stream cancels the prompt: one this run
          // posted, from the post until the prompt is over.
          const cancels = yield* Ref.make(false)
          // Whether the caller can find the prompt again, by its own id or the
          // one `Queued` reported.
          const findable = yield* Ref.make(running.promptId !== undefined)
          // A rejected workflow was never queued. A failure ComfyUI may get
          // over leaves the prompt for a retry, if the caller can find it.
          const keepOn = Effect.fnUntraced(function* (error: unknown) {
            if (
              Predicate.isTagged(error, "PromptValidationError") ||
              (isUnanswered(error) && (yield* Ref.get(findable)))
            ) {
              yield* Ref.set(cancels, false)
            }
          })
          const stop = Effect.fnUntraced(function* (exit: Exit.Exit<unknown, unknown>) {
            const gone = Exit.isFailure(exit) && callerGone(exit.cause)
            if ((yield* Ref.get(cancels)) && !(gone && (yield* Ref.get(findable)))) {
              yield* cancel(promptId)
            }
          })
          yield* Effect.addFinalizer((exit) => stop(exit))
          const place = yield* placeOf(promptId, running, Ref.set(cancels, true)).pipe(
            Effect.tapError((error) => keepOn(error))
          )
          yield* endTurn
          return followFrom(subscription, place, running.previews ?? false, Ref.set(cancels, false)).pipe(
            Stream.tap((event) => (RunEvent.guards.Queued(event) ? Ref.set(findable, true) : Effect.void)),
            Stream.tapError((error) => keepOn(error))
          )
        })
      )

    const watch = (watching: { readonly promptId: PromptId; readonly previews?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { promptId } = watching
          // A ComfyUI that this started would not have the prompt.
          const subscription = yield* ifRunning(connection.events)
          yield* drain(subscription)
          const place = yield* ifRunning(locate(promptId))
          if (Option.isNone(place)) {
            return yield* new PromptNotFound({ promptId })
          }
          return followFrom(subscription, place.value, watching.previews ?? false, Effect.void)
        })
      )

    // The queue is read again on a queue change or a reconnect, and whenever
    // `checkAfter` passes without a read, so it keeps coming while the socket
    // is down, and a read ComfyUI did not answer is made again though other
    // events (a running prompt's progress) keep coming. A read ComfyUI does
    // not answer is let go as a check is.
    const queueStatus = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* connection.events
        const events = yield* Stream.toQueue(Stream.fromSubscription(subscription), { capacity: "unbounded" })
        const checks = yield* makeChecks
        const due = yield* Ref.make(Duration.sum(yield* now, checkAfter))
        const postpone = Effect.flatMap(now, (time) => Ref.set(due, Duration.sum(time, checkAfter)))
        const read = checks
          .attempt(
            Effect.map(queue, (current): ReadonlyArray<ComfyQueue> => [current]),
            []
          )
          .pipe(Effect.ensuring(postpone))
        // The events that came before the next read is due, or by then.
        const take = Effect.gen(function* () {
          const wait = Duration.subtract(yield* Ref.get(due), yield* now)
          return Duration.isPositive(wait)
            ? Option.getOrElse(yield* Effect.timeoutOption(Queue.takeAll(events), wait), () => [])
            : yield* Queue.clear(events)
        })
        const next = Effect.gen(function* () {
          const batch = yield* take
          if (Array.isReadonlyArrayNonEmpty(batch)) {
            yield* checks.hear
          }
          const overdue = Duration.isGreaterThanOrEqualTo(yield* now, yield* Ref.get(due))
          return overdue || Array.some(batch, (event) => changesQueue(event)) ? yield* read : []
        })
        const initial = Effect.tap(queue, () => Effect.andThen(checks.hear, postpone))
        const changes = Stream.fromEffectRepeat(next).pipe(Stream.flattenIterable)
        return Stream.concat(Stream.fromEffect(initial), changes).pipe(Stream.changesWith(Wire.sameQueue))
      })
    )

    const listJobs = Effect.fnUntraced(function* (
      options: ListJobsOptions
    ): Effect.fn.Return<JobsPage, ComfyRequestError> {
      const keepTracebacks = yield* KeepTracebacks
      const status =
        options.status !== undefined && Array.isReadonlyArrayNonEmpty(options.status)
          ? Array.join(options.status, ",")
          : undefined
      return yield* Effect.map(
        getJson("/api/jobs", Wire.RawJobsListResponse, {
          ...(status === undefined ? {} : { status }),
          ...(options.workflowId === undefined ? {} : { workflow_id: options.workflowId }),
          ...(options.sortBy === undefined ? {} : { sort_by: options.sortBy }),
          ...(options.sortOrder === undefined ? {} : { sort_order: options.sortOrder }),
          ...(options.offset === undefined ? {} : { offset: options.offset }),
          ...(options.limit === undefined ? {} : { limit: options.limit })
        }),
        (response) => Wire.toJobsPage(response, keepTracebacks)
      )
    })

    const getJob = Effect.fnUntraced(function* (
      promptId: PromptId
    ): Effect.fn.Return<JobDetail, PromptNotFound | ComfyRequestError> {
      const keepTracebacks = yield* KeepTracebacks
      return yield* getJson(`/api/jobs/${pathPart(promptId)}`, Wire.RawJobDetailResponse).pipe(
        Effect.map((response) => Wire.toJobDetail(response, keepTracebacks)),
        Effect.catchTag("ComfyRequestError", (error) =>
          errorByStatus(error, { 404: () => new PromptNotFound({ promptId }) })
        )
      )
    })

    return Prompts.of({
      queue,
      history: ({ promptId, maxItems }) =>
        Effect.map(
          getJson(promptId === undefined ? "/api/history" : `/api/history/${pathPart(promptId)}`, Wire.RawHistory, {
            max_items: maxItems
          }),
          (answer) => Wire.toHistory(answer)
        ),
      listJobs,
      getJob,
      queuePrompt,
      run,
      watch,
      queueStatus
    })
  })
)

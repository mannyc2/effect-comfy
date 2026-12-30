/**
 * Queueing prompts and following them to the end.
 *
 * Queueing is safe to retry. Every workflow is sent with a prompt id (the
 * caller's, or a fresh UUID). When `POST /api/prompt` fails in transit, or a
 * proxy gives up on it, ComfyUI may or may not have queued it, and may do so
 * yet: it reads and checks a prompt a part at a time and answers others in
 * between, and it goes on when its caller has gone. So the id is looked up in
 * the queue and history for a moment (`arrived`) before the call ends, and the
 * workflow posted once more only when it stays out of both. An answer that does
 * not come is waited for until ComfyUI has the prompt.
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
 * under the same id, once ComfyUI has let go of it, since a run that stops
 * early interrupts its own prompt and its retry means to run it; one that
 * failed stays failed, so running it again needs a new id. The workflow is
 * made (a template's files uploaded) only when it is queued.
 *
 * A stream follows a prompt from the WebSocket events ComfyUI sends to this
 * connection's client id, and decides how it ended from `GET /api/history`,
 * which ComfyUI writes as it takes the prompt off its queue. It checks on
 * the prompt whenever the queue changes, the socket reconnects, or
 * `checkAfter` passes without news of the prompt, so a prompt whose events
 * were missed, or whose socket stays down, still ends; and one that left the
 * queue without reaching the history fails the stream with `PromptNotFound`.
 * `checks.ts` says when a check that ComfyUI does not answer fails the stream.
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
  Context,
  Data,
  Duration,
  Effect,
  Equal,
  Exit,
  HashSet,
  Layer,
  Option,
  Predicate,
  PubSub,
  Ref,
  Schedule,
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
  type ComfyRequestError,
  PromptNotFound,
  type PromptValidationError,
  type RunFailed,
  type RunInterrupted
} from "../ComfyError.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { type Followed, finish, foundRunning, isLast, isStart, react, Reaction, type Step } from "./follow.ts"
import { isUnanswered, makeChecks } from "./checks.ts"
import { type Gate, makeGate } from "./gate.ts"
import { ComfyHttp, decodeJson, errorByStatus, pathPart, requestError } from "./http.ts"
import { IfRunning, ifRunning } from "./ifRunning.ts"
import { oncePerConnection } from "./oncePerConnection.ts"
import { PreviewStore } from "./previews.ts"
import { secureRandom } from "./random.ts"
import { makeSharedRead } from "./sharedRead.ts"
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
    /** Interrupts the prompt if it runs, or, given none, whatever runs. */
    readonly interrupt: (promptId: PromptId | undefined) => Effect.Effect<void, ComfyRequestError>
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
// over a ComfyUI that stopped answering still ends, and how long the prompt of
// a call that stopped is looked for before that.
const cancelTimeout = Duration.seconds(10)

// How often a prompt that may still arrive is looked for: five times in a second and a half.
const looks = Schedule.exponential("100 millis").pipe(Schedule.upTo({ times: 4 }))

// Whether ComfyUI may have queued a prompt all the same. The one server error of
// its own is 500; the others are a proxy's, which may have passed the prompt on.
const isCutOff = (error: ComfyRequestError | PromptValidationError): error is ComfyRequestError =>
  Predicate.isTagged(error, "ComfyRequestError") && (error.status === undefined || error.status > 500)

const holds = (entries: ReadonlyArray<QueueEntry>, promptId: PromptId): boolean =>
  Array.some(entries, (entry) => entry.promptId === promptId)

const idsOf = (entries: ReadonlyArray<QueueEntry>) =>
  HashSet.fromIterable(Array.map(entries, (entry) => entry.promptId))

// A step is a result: an event, or how the run failed.
const toEvents = <E>(steps: Stream.Stream<Step, E>): Stream.Stream<RunEvent, E | RunFailed | RunInterrupted> =>
  Stream.mapEffect(steps, (step) => Effect.fromResult(step))

const drain = (subscription: PubSub.Subscription<ServerEvent>) => PubSub.takeUpTo(subscription, Number.MAX_SAFE_INTEGER)

// `own` says whether this connection queued the prompt, and so hears of it,
// `isFound` whether ComfyUI had it before the call that follows it, and
// `isRunning` whether it had begun. `isNew` tells it from the run of the id
// that the history had before it was queued.
type Place = Data.TaggedEnum<{
  Queued: {
    readonly entry: Queued
    readonly own: boolean
    readonly isFound: boolean
    readonly isRunning: boolean
    readonly isNew?: (entry: HistoryEntry) => boolean
    readonly workflow?: ApiWorkflow | undefined
  }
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
const stepsBefore = (reactions: ReadonlyArray<Reaction>): ReadonlyArray<Step> =>
  Array.flatMap(reactions, (reaction) =>
    Reaction.$is("Emit")(reaction) && !isLast(reaction.step) ? [reaction.step] : []
  )

const changesQueue = ServerEvent.isAnyOf(["Status", "Connected"])

// What the calls over one connection have to know of each other's prompts,
// whichever client, host or pool they come through.
class Turns extends Context.Service<
  Turns,
  {
    /** Held for a prompt id from the look whether ComfyUI has it to the end of the post. */
    readonly promptGate: Gate<PromptId>
    /** Held for a prompt while it is being cancelled: the caller that stopped a run does not wait for that. */
    readonly cancelGate: Gate<PromptId>
    /**
     * The prompts interrupted from here that may still run, until a run with the
     * id of one has seen it end. ComfyUI can run several at once.
     */
    readonly interrupted: Ref.Ref<HashSet.HashSet<PromptId>>
  }
>()("effect-comfy/internal/prompts/Turns") {}

const layerTurns = Layer.effect(
  Turns,
  Effect.all({
    promptGate: makeGate<PromptId>(),
    cancelGate: makeGate<PromptId>(),
    interrupted: Ref.make(HashSet.empty<PromptId>())
  })
)

/** Needs the connection the prompts are queued and followed through. */
export const layer: Layer.Layer<Prompts, never, ComfyConnection | ComfyHttp> = Layer.effect(
  Prompts,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson, postJson, raw } = yield* ComfyHttp
    const random = yield* secureRandom
    const previewStore = yield* Effect.serviceOption(PreviewStore)
    const { cancelGate, interrupted, promptGate } = yield* Turns
    const scope = yield* Effect.scope

    // A host shows the previews of a run that asked for none too.
    const eventsOf = (subscription: PubSub.Subscription<ServerEvent>) =>
      Option.match(previewStore, {
        onNone: () => Stream.fromSubscription(subscription),
        onSome: (store) =>
          Stream.tap(Stream.fromSubscription(subscription), (event) =>
            ServerEvent.guards.Preview(event)
              ? store.record(event.promptId, { format: event.format, image: event.image })
              : Effect.void
          )
      })

    // Without the workflows, which are most of the answer, as the last one is kept.
    const readQueue = Effect.map(getJson("/api/queue", Wire.RawQueue), (answer) => ({
      ...Wire.toQueue(answer),
      own: Wire.queuedBy(answer, connection.clientId)
    }))
    // A read that hangs must not hold up a cancel for all of its `cancelTimeout`.
    const patience = Duration.min(connection.checkAfter, Duration.seconds(5))
    // A call that may start ComfyUI must not be told that it does not run.
    const queueForCalls = yield* makeSharedRead(readQueue, patience)
    const queueForChecks = yield* makeSharedRead(readQueue, patience)
    const queueNow = Effect.gen(function* () {
      const { begun, newerThan } = (yield* IfRunning) ? queueForChecks : queueForCalls
      return (yield* newerThan(yield* begun)).value
    })
    const historyOf = (promptId: PromptId) => getJson(`/api/history/${pathPart(promptId)}`, Wire.RawHistory)
    const finished = (promptId: PromptId) =>
      Effect.map(historyOf(promptId), (history) => Wire.historyEntry(history, promptId))

    // Queue first, then history: ComfyUI moves a prompt from one to the other
    // atomically. The history keeps an earlier run of the id until the new one
    // ends, so it is not believed while the queue has the id, and `isIt` says
    // whether what it has is the run looked for.
    const locateIn = Effect.fnUntraced(function* (
      { own, pending, running }: Effect.Success<typeof readQueue>,
      promptId: PromptId,
      isIt: (entry: HistoryEntry) => boolean = () => true
    ) {
      const entry = Array.findFirst([...running, ...pending], (queued) => queued.promptId === promptId)
      if (Option.isSome(entry)) {
        const isRunning = holds(running, promptId)
        return Option.some<Place>(
          Place.Queued({ entry: entry.value, own: HashSet.has(own, promptId), isFound: true, isRunning })
        )
      }
      const ended = Option.filter(yield* finished(promptId), (found) => isIt(found))
      return Option.map(ended, (found): Place => Place.Finished({ entry: found }))
    })
    const locate = (promptId: PromptId, isIt?: (entry: HistoryEntry) => boolean) =>
      Effect.flatMap(queueNow, (queue) => locateIn(queue, promptId, isIt))

    // The prompt's place, if ComfyUI has it: queued, or already in the history.
    const lookUp = (promptId: PromptId, isIt?: (entry: HistoryEntry) => boolean) =>
      Effect.map(locate(promptId, isIt), (found) => Option.map(found, (place) => entryOf(place)))

    // The same for a prompt that was sent and not answered for, once it has had time to arrive.
    const arrived = (promptId: PromptId, isIt: (entry: HistoryEntry) => boolean) =>
      Effect.repeat(lookUp(promptId, isIt), { until: (found) => Option.isSome(found), schedule: looks })

    const post = Effect.fnUntraced(
      function* (body: {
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
        if (response.status === 400) {
          return yield* Wire.toRejection(yield* decodeJson(response, Wire.PromptRejected), keepTracebacks)
        }
        const accepted = yield* HttpClientResponse.filterStatusOk(response)
        return Wire.toQueued(yield* decodeJson(accepted, Wire.PromptAccepted), keepTracebacks)
      },
      Effect.catchTag("HttpClientError", (error) => requestError(error))
    )

    // `isNew` tells the prompt queued here from an earlier one in the history. A call that is
    // stopped waits for nothing: ComfyUI may still queue its prompt, which is looked for in the
    // background, until the client closes at the latest, and cancelled if `cancelsOn` says so.
    const queueAs = Effect.fnUntraced(function* (
      promptId: PromptId,
      queueing: Queueing,
      isNew: (entry: HistoryEntry) => boolean = () => true,
      cancelsOn: (exit: Exit.Exit<unknown, unknown>) => Effect.Effect<boolean> = () => Effect.succeed(false)
    ) {
      const answered = post({
        prompt: queueing.workflow,
        front: queueing.front,
        prompt_id: promptId,
        // Prompt events go only to the socket with this client id.
        client_id: connection.clientId,
        partial_execution_targets: queueing.outputs,
        number: queueing.queueNumber,
        extra_data: queueing.extraData,
        workflow_metadata: queueing.workflowMetadata
      })
      // The answer to a post may never come, as when the network went after it.
      // ComfyUI checks the workflow first, so a slow one is looked for, not cut off.
      const seen = Effect.sleep(connection.checkAfter).pipe(
        Effect.andThen(Effect.timeout(ifRunning(lookUp(promptId, (entry) => isNew(entry))), connection.checkAfter)),
        Effect.orElseSucceed(() => Option.none<QueueEntry>()),
        Effect.repeat({ until: (found) => Option.isSome(found) }),
        Effect.map(({ value }) => value)
      )
      const posted = Effect.raceFirst(answered, seen)
      // A ComfyUI that ended with the prompt knows nothing of it, and one that is
      // started in its place would be given it a second time.
      const isArrived = ifRunning(arrived(promptId, (entry) => isNew(entry)))
      // A look that fails says nothing of the prompt, so nothing is posted after it.
      const postOr = (unlessArrived: (error: ComfyRequestError) => typeof posted): typeof posted =>
        Effect.catchIf(
          posted,
          (error) => isCutOff(error),
          (error) =>
            Effect.flatMap(isArrived, (found) =>
              Option.isSome(found) ? Effect.succeed(found.value) : unlessArrived(error)
            )
        )
      const lookOn = Effect.fnUntraced(function* (exit: Exit.Exit<unknown, unknown>) {
        const isCancelled = yield* cancelsOn(exit)
        yield* cancelGate(promptId).pipe(
          Effect.andThen(Effect.ignore(Effect.timeout(isArrived, cancelTimeout))),
          Effect.ensuring(isCancelled ? takeOff(promptId) : Effect.void),
          Effect.scoped,
          Effect.forkIn(scope, { startImmediately: true })
        )
      })
      return yield* postOr(() => ifRunning(postOr((error) => Effect.fail(error)))).pipe(
        Effect.onExit((exit) => (Exit.hasInterrupts(exit) ? lookOn(exit) : Effect.void))
      )
    })

    const newPromptId = Effect.map(random.uuidV4(), (uuid) => PromptId.make(uuid))

    // Waits while another call queues the caller's own id. A new id is nobody else's.
    const takeTurn = (promptId: PromptId | undefined) =>
      promptId === undefined ? Effect.succeed(Effect.void) : promptGate(promptId)

    // Waits while the prompt of a call that stopped is looked for or cancelled.
    const settled = (promptId: PromptId) => Effect.asVoid(Effect.scoped(cancelGate(promptId)))

    // A caller's own id may be its retry of a call whose answer was lost, and
    // ComfyUI queues a prompt id it already has a second time, so it is looked
    // up before the first post.
    const queuePrompt = Effect.fn("Prompts.queuePrompt")(function* (queueing: Queueing) {
      if (queueing.promptId === undefined) {
        return yield* queueAs(yield* newPromptId, queueing)
      }
      yield* Effect.asVoid(takeTurn(queueing.promptId))
      yield* settled(queueing.promptId)
      const found = yield* lookUp(queueing.promptId)
      return Option.isSome(found) ? found.value : yield* queueAs(queueing.promptId, queueing)
    }, Effect.scoped)

    const queue = Effect.map(queueNow, ({ pending, running }): ComfyQueue => ({ running, pending }))

    // Given no prompt, ComfyUI interrupts whatever runs. Noted before it is asked,
    // since a proxy may give up on the answer, or this call on both, though
    // ComfyUI does it. Taken back when it was not reached, or refused.
    const interruptAmong = (running: HashSet.HashSet<PromptId>, promptId: PromptId | undefined) => {
      const isMeant = (id: PromptId) => promptId === undefined || id === promptId
      return Effect.flatMap(
        Ref.getAndUpdate(interrupted, (earlier) =>
          HashSet.filter(running, (id) => isMeant(id) || HashSet.has(earlier, id))
        ),
        (earlier) =>
          Effect.tapError(postJson("/api/interrupt", { prompt_id: promptId }), ({ status = 0 }) =>
            status > 500
              ? Effect.void
              : Ref.update(interrupted, (ids) => HashSet.filter(ids, (id) => !isMeant(id) || HashSet.has(earlier, id)))
          )
      )
    }

    // Asked for even when the queue cannot be read: any prompt interrupted before may then still run.
    const interrupt = (promptId: PromptId | undefined) =>
      Effect.map(queue, ({ running }) => idsOf(running)).pipe(
        Effect.catchTag("ComfyRequestError", () =>
          Effect.map(Ref.get(interrupted), (earlier) =>
            promptId === undefined ? earlier : HashSet.add(earlier, promptId)
          )
        ),
        Effect.flatMap((running) => interruptAmong(running, promptId))
      )

    // Takes a prompt off the queue, or interrupts it if it runs. Interrupting
    // only a prompt seen running keeps an older ComfyUI, which ignores the id
    // and interrupts whatever runs, off other prompts.
    const takeOff = (promptId: PromptId) =>
      Effect.gen(function* () {
        const before = yield* queue
        if (holds(before.pending, promptId)) {
          yield* postJson("/api/queue", { delete: [promptId] })
        }
        // It may have started between the read and the delete.
        const after = holds(before.pending, promptId) ? yield* queue : before
        if (holds(after.running, promptId)) {
          yield* interruptAmong(idsOf(after.running), promptId)
        }
      }).pipe(
        ifRunning,
        Effect.interruptible,
        Effect.timeout(cancelTimeout),
        Effect.ignore({ log: "Warn", message: `Could not cancel the prompt ${promptId}` })
      )
    const cancel = (promptId: PromptId) => Effect.scoped(Effect.andThen(cancelGate(promptId), takeOff(promptId)))

    // The queue is read again on a queue change or a reconnect, and whenever
    // `checkAfter` passes without a read, so it keeps coming while the socket
    // is down, and a read ComfyUI did not answer is made again though other
    // events (a running prompt's progress) keep coming.
    const queueStatus = Stream.unwrap(
      Effect.gen(function* () {
        const checks = yield* makeChecks(
          Stream.fromSubscription(yield* connection.events),
          (event) => (changesQueue(event) ? Option.some(event) : Option.none()),
          queueForChecks,
          connection
        )
        const read = checks.ask(
          ({ pending, running }) => Effect.succeed<ReadonlyArray<ComfyQueue>>([{ running, pending }]),
          []
        )
        const initial = Effect.tap(queue, checks.postpone)
        const changes = Stream.fromEffectRepeat(Effect.andThen(checks.take, read)).pipe(Stream.flattenIterable)
        return Stream.concat(Stream.fromEffect(initial), changes).pipe(Stream.changesWith(Wire.sameQueue))
      })
    )

    // The steps of the prompt's events; the last is how it ended. A prompt found
    // running has started, which ComfyUI tells only the client that queued it. Each
    // take holds everything buffered, and a recheck any of it asks for checks once,
    // after the steps of the rest. The number in `entry` and `isNew` tell this run of the prompt
    // from an earlier one under the same id, which the history keeps until this one ends: once
    // it has begun, what the history has after it is this one, however like the other.
    const follow = (
      subscription: PubSub.Subscription<ServerEvent>,
      prompt: Followed,
      {
        entry,
        isNew = () => true,
        isRunning
      }: Pick<Data.TaggedEnum.Value<Place, "Queued">, "entry" | "isNew" | "isRunning">
    ): Stream.Stream<Step, ComfyRequestError | PromptNotFound> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const checks = yield* makeChecks(
            eventsOf(subscription),
            (event) => {
              const reaction = react(prompt, event)
              return Reaction.$is("Skip")(reaction) ? Option.none() : Option.some(reaction)
            },
            queueForChecks,
            connection
          )
          const hasBegun = yield* Ref.make(isRunning)

          // How far the prompt is, if it runs or has ended. One in neither the queue nor
          // the history was taken off the queue, or ComfyUI restarted without it.
          const progress = Effect.fnUntraced(function* (look: Effect.Success<typeof readQueue>) {
            const begun = yield* Ref.get(hasBegun)
            const place = yield* locateIn(
              look,
              prompt.promptId,
              (ended) => ended.queueNumber === entry.queueNumber && (begun || isNew(ended))
            )
            if (Option.isNone(place)) {
              return yield* new PromptNotFound({ promptId: prompt.promptId })
            }
            return Place.$match(place.value, {
              Queued: (found) => (found.isRunning ? Option.some(foundRunning(prompt.promptId)) : Option.none<Step>()),
              Finished: (found) => Option.some(finish(found.entry))
            })
          })
          // Events taken while a check found the end were sent before it:
          // ComfyUI sends a node's output, then writes the history. Those that came
          // while it found the prompt running can have its real start among them.
          const check = Effect.gen(function* () {
            const step = yield* checks.ask((look) => progress(look), Option.none())
            if (Option.isSome(step)) {
              yield* Ref.set(hasBegun, true)
            }
            if (Option.isSome(step) && isLast(step.value)) {
              return Array.append(stepsBefore(yield* checks.rest), step.value)
            }
            return (yield* checks.hasNews) ? [] : Option.toArray(step)
          })

          // Every step in the batch comes first, up to one that ends the
          // prompt. Any check the batch asked for (`executing` with no node, a
          // reconnect, or a status change) is made at most once after them, and
          // never once a step already ended the prompt.
          const next = Effect.gen(function* () {
            const reactions = yield* checks.take
            const steps = emittedSteps(reactions)
            if (Array.isReadonlyArrayNonEmpty(steps)) {
              yield* checks.postpone
              yield* Ref.set(hasBegun, true)
            }
            const asks = Array.some(reactions, (reaction) => Reaction.$is("Check")(reaction)) || (yield* checks.isDue)
            return asks && !Array.some(steps, (step) => isLast(step)) ? Array.appendAll(steps, yield* check) : steps
          })

          return Stream.fromIterable(isRunning ? [foundRunning(prompt.promptId)] : []).pipe(
            Stream.concat(Stream.flattenIterable(Stream.fromEffectRepeat(next))),
            // Each check finds the prompt running again, but it started before any other step.
            Stream.zipWithIndex,
            Stream.filter(([step, index]) => index === 0 || !isStart(step)),
            Stream.map(([step]) => step),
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
      { outputs, previews = false }: Pick<Running<never>, "outputs" | "previews">,
      ended: Effect.Effect<void>
    ): Stream.Stream<RunEvent, FollowError> =>
      Place.$match(place, {
        Queued: ({ entry, isFound, own, workflow, ...begun }) =>
          follow(subscription, { promptId: entry.promptId, previews, own }, { entry, ...begun }).pipe(
            Stream.tap((step) => (isLast(step) ? ended : Effect.void)),
            toEvents,
            // `make` would read all of the workflow again.
            Stream.prepend<RunEvent>([
              {
                _tag: "Queued",
                ...entry,
                ...(workflow === undefined ? {} : { workflow }),
                ...(outputs === undefined ? {} : { outputs }),
                ...(isFound ? { found: true } : {})
              }
            ])
          ),
        Finished: ({ entry }) => Stream.fromEffect(Effect.andThen(ended, Effect.fromResult(finish(entry))))
      })

    // `locate`, once a prompt that was stopped from here is out of the queue:
    // its retry means to run it, not to see it end. The node that runs only
    // looks for an interrupt at its next step, a whole model load later at
    // worst, and until then ComfyUI has the prompt as if nothing had happened.
    const locateSettled = Effect.fnUntraced(function* (promptId: PromptId) {
      yield* settled(promptId)
      if (HashSet.has(yield* Ref.get(interrupted), promptId)) {
        yield* Stream.runDrain(Stream.takeWhile(queueStatus, (current) => holds(current.running, promptId)))
        yield* Ref.update(interrupted, (ids) => HashSet.remove(ids, promptId))
      }
      return yield* locate(promptId)
    })

    // The prompt ComfyUI has with the caller's id, if it may be followed, or
    // else the one this run queues, made and posted after `posting` runs.
    const placeOf = Effect.fnUntraced(function* <E>(
      promptId: PromptId,
      running: Running<E>,
      posting: Effect.Effect<void>,
      cancelsOn: (exit: Exit.Exit<unknown, unknown>) => Effect.Effect<boolean>
    ) {
      const found = running.promptId === undefined ? Option.none<Place>() : yield* locateSettled(promptId)
      if (Option.isSome(found) && !wasInterrupted(found.value)) {
        return found.value
      }
      const prompt = yield* running.prompt
      yield* posting
      // The history still has the interrupted run that was found, if any. Its
      // number alone does not tell it apart: the caller may give both runs one.
      const isNew = (entry: HistoryEntry) => !Equal.equals(found, Option.some(Place.Finished({ entry })))
      return Place.Queued({
        entry: yield* queueAs(promptId, { ...running, ...prompt }, (entry) => isNew(entry), cancelsOn),
        own: true,
        isFound: false,
        isRunning: false,
        isNew,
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
          const cancelsOn = Effect.fnUntraced(function* (exit: Exit.Exit<unknown, unknown>) {
            const gone = Exit.isFailure(exit) && callerGone(exit.cause)
            const isLeft = gone && (yield* Ref.get(findable))
            return (yield* Ref.getAndSet(cancels, false)) && !isLeft
          })
          yield* Effect.addFinalizer((exit) =>
            Effect.flatMap(cancelsOn(exit), (isCancelled) => (isCancelled ? cancel(promptId) : Effect.void))
          )
          // What came before the post is about an earlier run of the id.
          const posting = Effect.andThen(drain(subscription), Ref.set(cancels, true))
          const place = yield* placeOf(promptId, running, posting, (exit) => cancelsOn(exit)).pipe(
            Effect.tapError((error) => keepOn(error))
          )
          yield* endTurn
          return followFrom(subscription, place, running, Ref.set(cancels, false)).pipe(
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
          return followFrom(subscription, place.value, watching, Effect.void)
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
      interrupt,
      queuePrompt,
      run,
      watch,
      queueStatus
    })
  })
).pipe(Layer.provide(oncePerConnection(layerTurns)))

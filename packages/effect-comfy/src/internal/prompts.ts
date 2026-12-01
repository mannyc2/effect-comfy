/**
 * Queueing prompts and following them to the end.
 *
 * Queueing is safe to retry. Every workflow is sent with a prompt id (the
 * caller's, or a fresh UUID). When `POST /prompt` fails in transit, so that
 * ComfyUI may or may not have queued it, the id is looked up in the queue
 * and history, and the workflow posted once more only when it is in neither.
 * `queuePrompt` looks a caller's id up before the first post too, so a
 * caller who retries with the same id queues the workflow once; `run` does
 * the same, and follows the prompt ComfyUI already has with that id.
 *
 * A stream follows a prompt from the WebSocket events ComfyUI sends to this
 * connection's client id, and decides how it ended from `GET /history`,
 * which ComfyUI writes before it reports the prompt finished. History is
 * checked again whenever the queue changes, the socket reconnects, or no
 * event comes for `checkAfter`, so a prompt whose events were missed, or
 * whose socket stays down, still ends. A check ComfyUI does not answer (or
 * answers that it cannot yet) is let go until nothing has been heard from
 * ComfyUI for `unreachableAfter`; the stream then fails with that check's
 * error.
 *
 * A prompt `run` queues or follows belongs to its stream: when the stream
 * stops before the prompt ends (interrupted, taken from, or failed), the
 * prompt is taken off the queue, or interrupted if it already runs. Except
 * when the stream failed because ComfyUI stopped answering: then the prompt
 * is left on the server, for a `run` with the same id to follow to its end.
 * A prompt `watch` follows is left alone.
 */
import {
  Array,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  PubSub,
  Queue,
  Ref,
  Stream
} from "effect"
import { HttpBody, HttpClientResponse } from "effect/http"
import { ComfyConnection } from "../ComfyConnection.ts"
import { ServerEvent } from "../ComfyEvents.ts"
import { type HistoryEntry, PromptId, type Queue as ComfyQueue, QueueEntry, RunEvent } from "../ComfySchema.ts"
import {
  type ComfyRequestError,
  PromptNotFound,
  PromptValidationError,
  type RunFailed,
  type RunInterrupted
} from "../ComfyError.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { type Followed, finish, isLast, react, Reaction, type Step } from "./follow.ts"
import { ComfyHttp, decodeJson, isOutcomeUnknown, isTransient, pathPart, requestError } from "./http.ts"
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
}

/** A workflow to queue and follow; `previews` asks for live preview images. */
export interface Running extends Queueing {
  readonly previews?: boolean | undefined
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
    readonly queuePrompt: (queueing: Queueing) => Effect.Effect<QueueEntry, ComfyRequestError | PromptValidationError>
    readonly run: (
      running: Running
    ) => Stream.Stream<RunEvent, ComfyRequestError | PromptValidationError | RunFailed | RunInterrupted>
    readonly watch: (watching: {
      readonly promptId: PromptId
      readonly previews?: boolean | undefined
    }) => Stream.Stream<RunEvent, ComfyRequestError | PromptNotFound | RunFailed | RunInterrupted>
    /** The queue now and after every change. */
    readonly queueStatus: Stream.Stream<ComfyQueue, ComfyRequestError>
  }
>()("effect-comfy/internal/Prompts") {}

// How long cancelling a prompt may take before it is given up, so a stream
// over a ComfyUI that stopped answering still ends.
const cancelTimeout = Duration.seconds(10)

const holds = (entries: ReadonlyArray<QueueEntry>, promptId: PromptId): boolean =>
  Array.some(entries, (entry) => entry.promptId === promptId)

// A step is a result: an event, or how the run failed.
const toEvents = <E>(steps: Stream.Stream<Step, E>): Stream.Stream<RunEvent, E | RunFailed | RunInterrupted> =>
  Stream.mapEffect(steps, (step) => Effect.fromResult(step))

// Drops the events already buffered.
const drain = (subscription: PubSub.Subscription<ServerEvent>) => PubSub.takeUpTo(subscription, Number.MAX_SAFE_INTEGER)

type Place = Data.TaggedEnum<{
  Queued: { readonly entry: QueueEntry; readonly own: boolean }
  Finished: { readonly entry: HistoryEntry }
}>

const Place = Data.taggedEnum<Place>()

const entryOf = (place: Place): QueueEntry =>
  Place.$match(place, {
    Queued: ({ entry }) => entry,
    Finished: ({ entry }) => QueueEntry.make({ promptId: entry.promptId, number: entry.number })
  })

// What a reaction asks for: the steps to emit, after reading the history if
// need be. A recheck is done for the whole batch, after every reaction.
const perform = (reaction: Reaction, readHistory: Effect.Effect<ReadonlyArray<Step>, ComfyRequestError>) =>
  Reaction.$match(reaction, {
    Emit: ({ step }) => Effect.succeed<ReadonlyArray<Step>>([step]),
    Skip: () => Effect.succeed<ReadonlyArray<Step>>([]),
    ReadHistory: () => readHistory,
    Recheck: () => Effect.succeed<ReadonlyArray<Step>>([])
  })

// ComfyUI did not answer, or answered that it could not yet: a later try may succeed.
const isUnanswered = (error: ComfyRequestError | PromptValidationError | RunFailed | RunInterrupted): boolean =>
  Predicate.isTagged(error, "ComfyRequestError") && isTransient(error)

/** Needs the connection the prompts are queued and followed through. */
export const layer: Layer.Layer<Prompts, never, ComfyConnection | ComfyHttp> = Layer.effect(
  Prompts,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson, postJson, raw } = yield* ComfyHttp
    const random = yield* secureRandom
    const unreachableAfter = Duration.toMillis(connection.unreachableAfter)

    const rawQueue = getJson("/queue", Wire.RawQueue)
    const historyOf = (promptId: PromptId) => getJson(`/history/${pathPart(promptId)}`, Wire.RawHistory)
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

    // Queue first, then history: ComfyUI moves a prompt from one to the other atomically.
    const locate = Effect.fnUntraced(function* (promptId: PromptId) {
      const inQueue = yield* queued(promptId)
      if (Option.isSome(inQueue)) {
        return Option.some<Place>(Place.Queued(inQueue.value))
      }
      return Option.map(yield* finished(promptId), (entry): Place => Place.Finished({ entry }))
    })

    // The prompt's place, if ComfyUI has it: queued, or already in the history.
    const lookUp = (promptId: PromptId) =>
      Effect.map(locate(promptId), (found) => Option.map(found, (place) => entryOf(place)))

    const post = Effect.fnUntraced(function* (body: {
      readonly prompt: ApiWorkflow
      readonly front: boolean | undefined
      readonly prompt_id: PromptId
      readonly client_id: string
      readonly partial_execution_targets: ReadonlyArray<string> | undefined
    }) {
      const response = yield* raw.post("/prompt", { body: HttpBody.jsonUnsafe(body) })
      return yield* HttpClientResponse.matchStatus(response, {
        400: (rejected) =>
          Effect.flatMap(decodeJson(rejected, Wire.PromptRejected), ({ error, node_errors }) =>
            Effect.fail(
              new PromptValidationError({ message: error.message, errorType: error.type, nodeErrors: node_errors })
            )
          ),
        orElse: (answer) =>
          Effect.flatMap(HttpClientResponse.filterStatusOk(answer), (accepted) =>
            decodeJson(accepted, Wire.PromptAccepted)
          )
      })
    })

    const queueAs = Effect.fnUntraced(function* (promptId: PromptId, queueing: Queueing) {
      const body = {
        prompt: queueing.workflow,
        front: queueing.front,
        prompt_id: promptId,
        // Prompt events go only to the socket with this client id.
        client_id: connection.clientId,
        partial_execution_targets: queueing.outputs
      }
      const retry = Effect.flatMap(lookUp(promptId), (found) =>
        Option.isSome(found)
          ? Effect.succeed(found.value)
          : post(body).pipe(Effect.catchTag("HttpClientError", (error) => requestError(error)))
      )
      return yield* post(body).pipe(
        Effect.catchTag("HttpClientError", (error) => (isOutcomeUnknown(error) ? retry : requestError(error)))
      )
    })

    const newPromptId = Effect.map(random.uuidV4(), (uuid) => PromptId.make(uuid))

    // A caller's own id may be its retry of a call whose answer was lost, and
    // ComfyUI queues a prompt id it already has a second time, so it is looked
    // up before the first post.
    const queuePrompt = Effect.fn("Prompts.queuePrompt")(function* (queueing: Queueing) {
      if (queueing.promptId === undefined) {
        return yield* queueAs(yield* newPromptId, queueing)
      }
      const found = yield* lookUp(queueing.promptId)
      return Option.isSome(found) ? found.value : yield* queueAs(queueing.promptId, queueing)
    })

    const queue = Effect.map(rawQueue, (answer) => Wire.toQueue(answer))

    // Takes a prompt off the queue, or interrupts it if it runs. Interrupting
    // only a prompt seen running keeps an older ComfyUI, which ignores the id
    // and interrupts whatever runs, off other prompts.
    const cancel = (promptId: PromptId) =>
      Effect.gen(function* () {
        const before = yield* queue
        if (holds(before.pending, promptId)) {
          yield* postJson("/queue", { delete: [promptId] })
        }
        // It may have started between the read and the delete.
        const now = holds(before.pending, promptId) ? yield* queue : before
        if (holds(now.running, promptId)) {
          yield* postJson("/interrupt", { prompt_id: promptId })
        }
      }).pipe(
        Effect.interruptible,
        Effect.timeout(cancelTimeout),
        Effect.ignore({ log: "Warn", message: `Could not cancel the prompt ${promptId}` })
      )

    // The steps of the prompt's events; the last is how it ended. Events pass
    // through a queue: a take from it that the timeout interrupts consumes
    // nothing, where one from the subscription would lose its events. Each
    // take holds everything buffered, and a recheck any of it asks for reads
    // the history once, after the steps of the rest.
    const follow = (
      subscription: PubSub.Subscription<ServerEvent>,
      prompt: Followed
    ): Stream.Stream<Step, ComfyRequestError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const events = yield* Stream.toQueue(Stream.fromSubscription(subscription), { capacity: "unbounded" })
          // When ComfyUI was last heard from: an event, or an answered read.
          const heard = yield* Ref.make(yield* Clock.currentTimeMillis)
          const hear = Effect.flatMap(Clock.currentTimeMillis, (now) => Ref.set(heard, now))
          const unanswered = (error: ComfyRequestError) =>
            Effect.flatMap(Effect.all([Clock.currentTimeMillis, Ref.get(heard)]), ([now, last]) =>
              now - last < unreachableAfter ? Effect.succeed([]) : Effect.fail(error)
            )
          const readHistory: Effect.Effect<ReadonlyArray<Step>, ComfyRequestError> = finished(prompt.promptId).pipe(
            Effect.tap(() => hear),
            Effect.map((entry) => Option.toArray(Option.map(entry, (done) => finish(done)))),
            Effect.catchIf(
              (error) => isTransient(error),
              (error) => unanswered(error)
            )
          )
          const reactTo = Effect.fnUntraced(function* (batch: ReadonlyArray<ServerEvent>) {
            const reactions = Array.map(batch, (event) => react(prompt, event))
            const steps = Array.flatten(yield* Effect.forEach(reactions, (reaction) => perform(reaction, readHistory)))
            const rechecks =
              Array.some(reactions, (reaction) => Reaction.$is("Recheck")(reaction)) &&
              !Array.some(steps, (step) => isLast(step))
            return rechecks ? Array.appendAll(steps, yield* readHistory) : steps
          })
          return Stream.fromEffectRepeat(Effect.timeoutOption(Queue.takeAll(events), connection.checkAfter)).pipe(
            Stream.mapEffect((taken) =>
              Option.match(taken, {
                // Nothing for `checkAfter`: the prompt may have ended unseen.
                onNone: () => readHistory,
                onSome: (batch) => Effect.andThen(hear, reactTo(batch))
              })
            ),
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
    ): Stream.Stream<RunEvent, ComfyRequestError | RunFailed | RunInterrupted> =>
      Place.$match(place, {
        Queued: ({ entry, own }) =>
          follow(subscription, { promptId: entry.promptId, previews, own }).pipe(
            Stream.tap((step) => (isLast(step) ? ended : Effect.void)),
            toEvents,
            Stream.prepend([RunEvent.cases.Queued.make(entry)])
          ),
        Finished: ({ entry }) => Stream.fromEffect(Effect.andThen(ended, Effect.fromResult(finish(entry))))
      })

    // A caller's own id may be its retry's, so the prompt ComfyUI has with it
    // is followed rather than queued twice.
    const placeOf = Effect.fnUntraced(function* (promptId: PromptId, running: Running) {
      const found = running.promptId === undefined ? Option.none<Place>() : yield* locate(promptId)
      return Option.isSome(found) ? found.value : Place.Queued({ entry: yield* queueAs(promptId, running), own: true })
    })

    const run = (running: Running) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before queueing, so no event is missed, and drop what
          // came before: the queue and history read after it are newer.
          const subscription = yield* connection.events
          yield* drain(subscription)
          const promptId = running.promptId ?? (yield* newPromptId)
          // Whether stopping the stream cancels the prompt: not once the
          // prompt is over or when it was never queued, nor when ComfyUI
          // stopped answering, which leaves the prompt for a retry.
          const cancels = yield* Ref.make(true)
          const keep = Ref.set(cancels, false)
          const keepOn = (error: ComfyRequestError | PromptValidationError | RunFailed | RunInterrupted) =>
            Predicate.isTagged(error, "PromptValidationError") || isUnanswered(error) ? keep : Effect.void
          yield* Effect.addFinalizer(() =>
            Effect.flatMap(Ref.get(cancels), (cancelling) => (cancelling ? cancel(promptId) : Effect.void))
          )
          const place = yield* placeOf(promptId, running).pipe(Effect.tapError((error) => keepOn(error)))
          return followFrom(subscription, place, running.previews ?? false, keep).pipe(
            Stream.tapError((error) => keepOn(error))
          )
        })
      )

    const watch = (watching: { readonly promptId: PromptId; readonly previews?: boolean | undefined }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { promptId } = watching
          const subscription = yield* connection.events
          yield* drain(subscription)
          const place = yield* locate(promptId)
          if (Option.isNone(place)) {
            return yield* new PromptNotFound({ promptId })
          }
          return followFrom(subscription, place.value, watching.previews ?? false, Effect.void)
        })
      )

    const queueStatus = Stream.unwrap(
      Effect.map(connection.events, (subscription) => {
        const changes = Stream.fromSubscription(subscription).pipe(
          Stream.filter(ServerEvent.isAnyOf(["Status", "Connected"])),
          Stream.mapEffect(() => queue)
        )
        return Stream.concat(Stream.fromEffect(queue), changes).pipe(Stream.changesWith(Wire.sameQueue))
      })
    )

    return Prompts.of({
      queue,
      history: ({ promptId, maxItems }) =>
        Effect.map(
          getJson(promptId === undefined ? "/history" : `/history/${pathPart(promptId)}`, Wire.RawHistory, {
            max_items: maxItems
          }),
          (answer) => Wire.toHistory(answer)
        ),
      queuePrompt,
      run,
      watch,
      queueStatus
    })
  })
)

/**
 * The waits of a ComfyUI that starts and stops (a rented GPU, an autoscaled
 * pod), shared by `ComfyLifecycle`, for one server through the client, and
 * `PoolLifecycle`, for a backend of a pool: until ComfyUI answers with the
 * node classes a caller needs, and until its queue is empty. Each caller
 * turns what a wait found into an error of its own.
 */
import { Array, Duration, Effect, Formatter, Option, Ref, Schedule, Schema, Stream } from "effect"
import { InvalidOption } from "../ComfyConnection.ts"
import { ComfyRequestError } from "../ComfyError.ts"
import type { Queue } from "../ComfySchema.ts"

/** How long, how often, and for which node classes `untilReady` checks. */
export interface ReadySettings {
  readonly timeout: Duration.Duration
  readonly interval: Duration.Duration
  readonly nodeClasses: ReadonlyArray<string>
}

// A booting GPU image (drivers, custom nodes, their imports) takes minutes
// rather than seconds, and a check is one GET that fails at once while
// nothing listens.
const defaultReadyTimeout = Duration.minutes(5)
const defaultInterval = Duration.seconds(1)
const defaultDrainTimeout = Duration.minutes(5)

const positive = (option: string, input: Duration.Input): Effect.Effect<Duration.Duration> =>
  Option.match(Duration.fromInput(input), {
    onNone: () => invalid(option, input),
    onSome: (duration) =>
      Duration.isFinite(duration) && Duration.isPositive(duration) ? Effect.succeed(duration) : invalid(option, input)
  })

const invalid = (option: string, input: unknown) =>
  Effect.die(
    new InvalidOption({ option, value: Formatter.format(input), expected: "a finite duration longer than zero" })
  )

/** The settings `options` give, with the defaults; dies with `InvalidOption` for a duration it cannot take. */
export const readySettings = Effect.fnUntraced(function* (
  options:
    | {
        readonly timeout?: Duration.Input | undefined
        readonly interval?: Duration.Input | undefined
        readonly nodeClasses?: ReadonlyArray<string> | undefined
      }
    | undefined
): Effect.fn.Return<ReadySettings> {
  return {
    timeout: yield* positive("timeout", options?.timeout ?? defaultReadyTimeout),
    interval: yield* positive("interval", options?.interval ?? defaultInterval),
    nodeClasses: options?.nodeClasses ?? []
  }
})

/** How long `drainWhenIdle` waits, with the default; dies with `InvalidOption` for one it cannot take. */
export const drainTimeout = (options: { readonly timeout?: Duration.Input | undefined } | undefined) =>
  positive("timeout", options?.timeout ?? defaultDrainTimeout)

/**
 * What the last check found when ComfyUI was not ready: the error of a
 * check ComfyUI did not answer, or the node classes an answer lacked. Both
 * are empty when no check ended before the deadline.
 */
export interface LastCheck {
  readonly lastError: Option.Option<ComfyRequestError>
  readonly missingNodeClasses: ReadonlyArray<string>
}

/** What the last check found, as the end of an error's message. */
export const readinessMessage = (error: {
  readonly timeout: Duration.Duration
  readonly lastError?: ComfyRequestError | undefined
  readonly missingNodeClasses: ReadonlyArray<string>
}): string => {
  const within = `within ${Duration.format(error.timeout)}`
  if (Array.isReadonlyArrayNonEmpty(error.missingNodeClasses)) {
    return `answered without the node classes ${Array.join(error.missingNodeClasses, ", ")} ${within}`
  }
  return error.lastError === undefined
    ? `did not answer ${within}`
    : `was not ready ${within}: ${error.lastError.message}`
}

/** The counts of the queue last read, as the end of an error's message. */
export const queueSummary = (queue: Queue | undefined): string =>
  queue === undefined ? "" : ` (${queue.running.length} running, ${queue.pending.length} pending)`

// A check that found ComfyUI not ready yet: the next one comes after `interval`.
class NotYet extends Schema.TaggedError<NotYet, { readonly brand: unique symbol }>()("NotYet", {}) {}

const isNotYet = Schema.is(NotYet)
const isRequestError = Schema.is(ComfyRequestError)

/**
 * Asks `hasClass` (whether ComfyUI has a node class, from its `/object_info`)
 * at once, then every `interval`, until an answer has each of `nodeClasses`, for
 * at most `timeout` in all: a check still waiting at the deadline is
 * stopped. A check fails with a `ComfyRequestError` while nothing listens
 * (or a proxy in front of a booting ComfyUI answers 502), and is asked
 * again; any other error ends the wait at once. When time runs out it fails
 * with `notReady` of what the last check found.
 */
export const untilReady = <E, E2>(
  hasClass: Effect.Effect<(nodeClass: string) => boolean, ComfyRequestError | E>,
  settings: ReadySettings,
  notReady: (last: LastCheck) => E2
): Effect.Effect<void, Exclude<E, ComfyRequestError> | E2> =>
  Effect.gen(function* () {
    const last = yield* Ref.make<LastCheck>({ lastError: Option.none(), missingNodeClasses: [] })
    const giveUp = Effect.flatMap(Ref.get(last), (found) => Effect.fail(notReady(found)))
    const check = hasClass.pipe(
      Effect.catchIf(
        (error) => isRequestError(error),
        (error) =>
          Effect.andThen(
            Ref.set(last, { lastError: Option.some(error), missingNodeClasses: [] }),
            Effect.fail(new NotYet())
          )
      ),
      Effect.flatMap((has) => {
        const missingNodeClasses = Array.filter(settings.nodeClasses, (nodeClass) => !has(nodeClass))
        return Array.isReadonlyArrayNonEmpty(missingNodeClasses)
          ? Effect.andThen(Ref.set(last, { lastError: Option.none(), missingNodeClasses }), Effect.fail(new NotYet()))
          : Effect.void
      })
    )
    // Bounded by the timeout and the checks that fit in it, not by the
    // schedule's own elapsed time: that is read from the system clock, which a
    // machine that just booted may set forward.
    return yield* Effect.retry(check, {
      schedule: Schedule.spaced(settings.interval),
      times: Math.ceil(Duration.toMillis(settings.timeout) / Duration.toMillis(settings.interval)),
      while: (error) => isNotYet(error)
    }).pipe(
      Effect.catchIf(
        (error) => isNotYet(error),
        () => giveUp
      ),
      Effect.timeoutOrElse({ duration: settings.timeout, orElse: () => giveUp })
    )
  })

/** Whether nothing runs and nothing waits. */
export const isEmpty = (queue: Queue): boolean => queue.running.length === 0 && queue.pending.length === 0

/**
 * Reads `queues` (a `QueueStatus` stream: the queue now, then after every
 * change) until it gives an empty queue, keeping each in `seen` for the
 * error a caller's deadline fails with. `QueueStatus` does not end; one
 * that did, with the queue not empty, is a defect.
 */
export const untilEmpty = <E>(queues: Stream.Stream<Queue, E>, seen: Ref.Ref<Option.Option<Queue>>) =>
  Effect.flatMap(
    Stream.runHead(
      Stream.filter(
        Stream.tap(queues, (queue) => Ref.set(seen, Option.some(queue))),
        (queue) => isEmpty(queue)
      )
    ),
    (empty) =>
      Option.match(empty, {
        onNone: () => Effect.die("The queue's stream ended before the queue was empty"),
        onSome: () => Effect.void
      })
  )

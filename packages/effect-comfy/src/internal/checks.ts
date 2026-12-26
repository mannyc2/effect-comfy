/**
 * How a stream that lives on the socket's events (a prompt's, the queue's)
 * gets by without them: it asks ComfyUI itself, `checkAfter` after it last
 * heard what it waits for.
 *
 * A check ComfyUI does not answer, or answers that it cannot yet, is let go
 * until ComfyUI has gone `unreachableAfter` without being heard from (an event
 * or an answered check); the check then fails with its error. Once checks
 * start failing, events no longer count, so a proxy that passes the socket but
 * fails every request still fails the stream. A check gets only the time left,
 * so one that is never answered fails it too.
 *
 * Only time in which ComfyUI is asked counts. When the program stands still
 * (a laptop sleeps, a browser freezes the tab), nobody asks, though its clock
 * may go on. Nor does anyone while the events a stream waits for put the next
 * check off. ComfyUI may have been there all along, so it is asked again after
 * either, and has `unreachableAfter` anew to answer.
 */
import {
  type Cause,
  Duration,
  Effect,
  Option,
  type PubSub,
  Queue,
  Ref,
  Result,
  Schema,
  type Scope,
  Stream
} from "effect"
import type { ComfyConnection } from "../ComfyConnection.ts"
import type { ServerEvent } from "../ComfyEvents.ts"
import { ComfyRequestError } from "../ComfyError.ts"
import { isTransient, unreachable } from "./http.ts"
import { ifRunning } from "./ifRunning.ts"
import { now } from "./monotonic.ts"

const isRequestError = Schema.is(ComfyRequestError)

/** Whether ComfyUI did not answer, or answered that it could not yet: a later try may succeed. */
export const isUnanswered = (error: unknown): error is ComfyRequestError => isRequestError(error) && isTransient(error)

/** The events of one stream, and its checks. */
export interface Checks {
  /** The events that come before the next check is due, or by then. `Done` once no more will. */
  readonly take: Effect.Effect<ReadonlyArray<ServerEvent>, Cause.Done>
  /** The events that are here already. */
  readonly rest: Effect.Effect<ReadonlyArray<ServerEvent>, Cause.Done>
  /** Whether the next check is due. */
  readonly isDue: Effect.Effect<boolean>
  /** Puts the next check off, as the stream has what it waits for. */
  readonly postpone: Effect.Effect<void>
  /** Counts ComfyUI as heard from. */
  readonly hear: Effect.Effect<void>
  /** Asks ComfyUI, and puts the next check off; `unanswered` when it is let go. */
  readonly ask: <A, E>(check: Effect.Effect<A, E>, unanswered: A) => Effect.Effect<A, E | ComfyRequestError>
}

/** When an unanswered check began to count against ComfyUI, and when and how the last one failed. */
interface Failing {
  readonly since: Duration.Duration
  readonly at: Duration.Duration
  readonly error: ComfyRequestError
}

/** The checks of a stream over `subscription`, the first of them `checkAfter` from now. */
export const makeChecks = Effect.fnUntraced(function* (
  subscription: PubSub.Subscription<ServerEvent>,
  { checkAfter, unreachableAfter }: Pick<ComfyConnection["Service"], "checkAfter" | "unreachableAfter">
): Effect.fn.Return<Checks, never, Scope.Scope> {
  // A take from the queue that a timeout interrupts consumes nothing, where
  // one from the subscription would lose its events.
  const events = yield* Stream.toQueue(Stream.fromSubscription(subscription), { capacity: "unbounded" })
  const start = yield* now
  const heard = yield* Ref.make(start)
  const due = yield* Ref.make(Duration.sum(start, checkAfter))
  const failing = yield* Ref.make(Option.none<Failing>())

  const hear = Effect.flatMap(now, (time) => Ref.set(heard, time))
  const postpone = Effect.flatMap(now, (time) => Ref.set(due, Duration.sum(time, checkAfter)))

  // Later than a busy machine explains.
  const isLate = (time: Duration.Duration, expected: Duration.Duration) =>
    Duration.isGreaterThan(Duration.subtract(time, expected), checkAfter)

  const attempt = Effect.fnUntraced(function* <A, E>(check: Effect.Effect<A, E>, unanswered: A) {
    const started = yield* now
    const lastHeard = yield* Ref.get(heard)
    const failed = Option.filter(yield* Ref.get(failing), ({ at }) => !isLate(started, Duration.sum(at, checkAfter)))
    // Counted from before the first check that failed.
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

  const rest = Queue.clear(events)

  return {
    take: Effect.gen(function* () {
      const wait = Duration.subtract(yield* Ref.get(due), yield* now)
      return Duration.isPositive(wait)
        ? Option.getOrElse(yield* Effect.timeoutOption(Queue.takeAll(events), wait), () => [])
        : yield* rest
    }),
    rest,
    isDue: Effect.gen(function* () {
      return Duration.isGreaterThanOrEqualTo(yield* now, yield* Ref.get(due))
    }),
    postpone,
    hear,
    ask: (check, unanswered) => Effect.ensuring(attempt(check, unanswered), postpone)
  }
})

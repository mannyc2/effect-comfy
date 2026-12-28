/**
 * How a stream that lives on the socket's events (a prompt's, the queue's)
 * gets by without them: it looks at ComfyUI's queue itself, `checkAfter` after
 * it last heard what it waits for. The streams of a client share a look (see
 * `sharedRead.ts`): one that began after a stream last heard answers its check.
 *
 * Only the events that a stream waits for are kept for it. One that is read
 * slowly, or no more, as by a browser that went to sleep, would hold every
 * preview of everyone's runs otherwise.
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
import { type Cause, Duration, Effect, Option, Queue, Ref, Result, Schema, type Scope, Stream } from "effect"
import type { ComfyConnection } from "../ComfyConnection.ts"
import type { ServerEvent } from "../ComfyEvents.ts"
import { ComfyRequestError } from "../ComfyError.ts"
import { isTransient, unreachable } from "./http.ts"
import { ifRunning } from "./ifRunning.ts"
import { now } from "./monotonic.ts"
import type { SharedRead } from "./sharedRead.ts"

const isRequestError = Schema.is(ComfyRequestError)

/** Whether ComfyUI did not answer, or answered that it could not yet: a later try may succeed. */
export const isUnanswered = (error: unknown): error is ComfyRequestError => isRequestError(error) && isTransient(error)

/** What one stream waits for, `News` that it makes of the events, and its checks, each of a `Look` at the queue. */
export interface Checks<News, Look> {
  /** The news that comes before the next check is due, or by then. `Done` once no more will. */
  readonly take: Effect.Effect<ReadonlyArray<News>, Cause.Done>
  /** The news that is here already. */
  readonly rest: Effect.Effect<ReadonlyArray<News>, Cause.Done>
  /** Whether there is any. */
  readonly hasNews: Effect.Effect<boolean>
  /** Whether the next check is due. */
  readonly isDue: Effect.Effect<boolean>
  /** Puts the next check off, as the stream has what it waits for. */
  readonly postpone: Effect.Effect<void>
  /** Asks ComfyUI, and puts the next check off; `unanswered` when it is let go. */
  readonly ask: <A, E>(
    check: (look: Look) => Effect.Effect<A, E>,
    unanswered: A
  ) => Effect.Effect<A, E | ComfyRequestError>
}

/** When an unanswered check began to count against ComfyUI, and when and how the last one failed. */
interface Failing {
  readonly since: Duration.Duration
  readonly at: Duration.Duration
  readonly error: ComfyRequestError
}

/** The checks of a stream over `events`, the first of them `checkAfter` from now. `newsOf` gives none for what it skips. */
export const makeChecks = Effect.fnUntraced(function* <News, Look>(
  events: Stream.Stream<ServerEvent>,
  newsOf: (event: ServerEvent) => Option.Option<News>,
  looks: SharedRead<Look, ComfyRequestError>,
  { checkAfter, unreachableAfter }: Pick<ComfyConnection["Service"], "checkAfter" | "unreachableAfter">
): Effect.fn.Return<Checks<News, Look>, never, Scope.Scope> {
  const start = yield* now
  const heard = yield* Ref.make(start)
  const due = yield* Ref.make(Duration.sum(start, checkAfter))
  // How many looks had begun when the stream last heard what it waits for.
  const known = yield* Ref.make(yield* looks.begun)
  const failing = yield* Ref.make(Option.none<Failing>())

  const catchUp = Effect.flatMap(looks.begun, (begun) => Ref.set(known, begun))
  const postponeFrom = (time: Duration.Duration) =>
    Effect.andThen(Ref.set(due, Duration.sum(time, checkAfter)), catchUp)
  const postpone = Effect.flatMap(now, (time) => postponeFrom(time))

  // Every event tells that ComfyUI is there. A take from the queue that a timeout
  // interrupts consumes nothing, where one from the subscription would lose its events.
  const news = yield* events.pipe(
    Stream.filterMapEffect((event) => {
      const found = newsOf(event)
      return Effect.flatMap(now, (time) => Ref.set(heard, time)).pipe(
        Effect.andThen(Option.isSome(found) ? catchUp : Effect.void),
        Effect.as(Result.fromOption(found, () => undefined))
      )
    }),
    Stream.toQueue({ capacity: "unbounded" })
  )

  // Later than a busy machine explains.
  const isLate = (time: Duration.Duration, expected: Duration.Duration) =>
    Duration.isGreaterThan(Duration.subtract(time, expected), checkAfter)

  const attempt = Effect.fnUntraced(function* <A, E>(check: (look: Look) => Effect.Effect<A, E>, unanswered: A) {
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
    const answered = Effect.flatMap(looks.newerThan(yield* Ref.get(known)), ({ at, value }) =>
      Effect.map(check(value), (answer) => ({ at, answer }))
    )
    const result = yield* Effect.result(
      Effect.timeoutOrElse(ifRunning(answered), { duration: left, orElse: () => Effect.fail(unreachable()) })
    )
    if (Result.isSuccess(result)) {
      const { answer, at } = result.success
      yield* Ref.set(failing, Option.none())
      yield* Ref.update(heard, (last) => Duration.max(last, at))
      yield* postponeFrom(at)
      return answer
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
    yield* postponeFrom(at)
    return unanswered
  })

  const rest = Queue.clear(news)

  return {
    take: Effect.gen(function* () {
      const wait = Duration.subtract(yield* Ref.get(due), yield* now)
      return Duration.isPositive(wait)
        ? Option.getOrElse(yield* Effect.timeoutOption(Queue.takeAll(news), wait), () => [])
        : yield* rest
    }),
    rest,
    hasNews: Effect.map(Queue.size(news), (size) => size > 0),
    isDue: Effect.gen(function* () {
      return Duration.isGreaterThanOrEqualTo(yield* now, yield* Ref.get(due))
    }),
    postpone,
    ask: attempt
  }
})

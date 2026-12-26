/** Time as a clock on the wall does not give it: it only goes forward. */
import { Clock, Duration, Effect } from "effect"

/** A reading of the monotonic clock, so a change of the wall clock changes no age and moves no deadline. */
export const now: Effect.Effect<Duration.Duration> = Effect.map(Clock.monotonicTimeNanos, (nanos) =>
  Duration.nanos(nanos)
)

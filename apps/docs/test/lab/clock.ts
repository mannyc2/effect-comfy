import { Effect } from "effect"
import { TestClock } from "effect/testing"

/** A run that is stopped tells its servers, which takes a moment. Without this, a test that ends before its run waits for good. */
export const letRunsEnd = Effect.addFinalizer(() =>
  Effect.forkDetach(Effect.repeat(TestClock.adjust("50 millis"), { times: 100 }))
)

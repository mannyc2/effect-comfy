/**
 * Runs a lab on a clock that goes on as soon as nothing else does, and with
 * the same chance every time. What it records is the same on every computer,
 * however busy, and nobody waits for it.
 */
import { Effect, Random } from "effect"
import { TestClock } from "effect/testing"
import { withLayer } from "../../src/app/withLayer.ts"

// A promise settles in turns that the clock doesn't know of, so the lab gets a few before time goes on.
const skip = Effect.andThen(TestClock.adjust("20 millis"), Effect.repeat(Effect.yieldNow, { times: 5 }))

/** What the lab reads from outside, it has to have before. */
export const skippingTime = <A, E, R>(lab: Effect.Effect<A, E, R>, seed = "a figure") =>
  Random.withSeed(withLayer(Effect.raceFirst(lab, Effect.forever(skip)), TestClock.layer()), seed)

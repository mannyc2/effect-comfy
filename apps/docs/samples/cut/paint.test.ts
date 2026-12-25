import { assert, it } from "@effect/vitest"
import { Array, Duration, Effect } from "effect"
import { FakeComfy } from "effect-comfy/testing"
import { TestClock } from "effect/testing"
import { outputs, progress, takes } from "./pace.ts"
import { paint } from "./paint.ts"

const { Succeed } = FakeComfy.Outcome.cases

// oxlint-disable effecttsgo/strict-effect-provide -- each case has a ComfyUI of its own, which hangs up at another moment

// ---cut---
/** A ComfyUI that hangs up on you in the middle of a run. */
const cutOffAfter = (moment: Duration.Duration) =>
  FakeComfy.layerClientWith({
    onPrompt: Effect.fnUntraced(function* () {
      const { dropSockets } = yield* FakeComfy.Fake
      yield* Effect.forkDetach(
        Effect.delay(dropSockets, moment)
      )
      return Succeed.make({ takes, progress, outputs })
    })
  })

const cuts = Array.makeBy(60, (n) => Duration.millis(200 * n))
const skipTime = Effect.forever(TestClock.adjust("100 millis"))

it.effect.each(cuts)("one picture, cut at %s", (cut) =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const images = yield* Effect.raceFirst(paint, skipTime)
    assert.lengthOf(images, 1)
    assert.lengthOf(yield* submittedWorkflows, 1)
  }).pipe(Effect.provide(cutOffAfter(cut)))
)

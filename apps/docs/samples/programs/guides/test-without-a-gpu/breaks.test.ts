// @name paint.test.ts
// oxlint-disable effecttsgo/strict-effect-provide -- each test has a ComfyUI of its own
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { ComfyError } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { paint } from "./paint.ts"
import { picture } from "./workflow.ts"

const balloons = {
  text: "hot air balloons over a meadow",
  width: 1024,
  height: 1024
}
const { ids, workflow } = picture(balloons)
const { Fail } = FakeComfy.Outcome.cases

it.effect("paints what it is asked for", () =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const bytes = yield* paint(balloons)
    assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
    assert.deepStrictEqual(yield* submittedWorkflows, [workflow])
  }).pipe(Effect.provide(FakeComfy.layerClient))
)

const DiskFull = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      Fail.make({
        nodeId: ids.picture,
        exceptionType: "OSError",
        message: "[Errno 28] No space left on device"
      })
    )
})

it.effect("tries only once when the disk is full", () =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const error = yield* Effect.flip(paint(balloons))
    assert.instanceOf(error, ComfyError.RunFailed)
    assert.lengthOf(yield* submittedWorkflows, 1)
  }).pipe(Effect.provide(DiskFull))
)

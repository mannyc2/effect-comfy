// @name paint.test.ts
// oxlint-disable effecttsgo/strict-effect-provide -- each test has a ComfyUI of its own
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { FakeComfy } from "effect-comfy/testing"
import { paint } from "./paint.ts"
import { picture } from "./workflow.ts"

const balloons = {
  text: "hot air balloons over a meadow",
  width: 1024,
  height: 1024
}
const { workflow } = picture(balloons)

it.effect("paints what it is asked for", () =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const bytes = yield* paint(balloons)
    assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
    assert.deepStrictEqual(yield* submittedWorkflows, [workflow])
  }).pipe(Effect.provide(FakeComfy.layerClient))
)

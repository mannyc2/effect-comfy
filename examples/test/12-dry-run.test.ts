import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer } from "effect"
import { ComfyError } from "effect-comfy"
import { DryRun, FakeComfy } from "effect-comfy/testing"
import { makeCovers } from "../src/12-dry-run.ts"

// The dry run reads the fake's classes and models, as it would a real
// ComfyUI's; `provideMerge` keeps the fake visible to the test.
const Env = DryRun.layerFromClient.pipe(Layer.provideMerge(FakeComfy.layerClient))

layer(Env, { buildPerTest: true })("12-dry-run", (it) => {
  it.effect("makes a cover for each title without queueing anything on the server", () =>
    Effect.gen(function* () {
      const images = yield* makeCovers({ titles: ["Night Drive", "Low Tide"], size: 512 })
      assert.deepStrictEqual(images, [
        { filename: "cover_00001_.png", subfolder: "covers", type: "output" },
        { filename: "cover_00002_.png", subfolder: "covers", type: "output" }
      ])
      const dryRun = yield* DryRun.DryRun
      assert.strictEqual((yield* dryRun.queued).length, 2)
      const fake = yield* FakeComfy.Fake
      assert.deepStrictEqual(yield* fake.submittedWorkflows, [])
    })
  )

  it.effect("refuses a size ComfyUI refuses, as ComfyUI does", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(makeCovers({ titles: ["Night Drive"], size: 8 }))
      assert.instanceOf(error, ComfyError.PromptValidationError)
      assert.deepStrictEqual(
        Array.map(ComfyError.validationIssues(error), ({ message, nodeId }) => [nodeId, message]),
        [
          ["5", "Value 8 smaller than min of 16"],
          ["5", "Value 8 smaller than min of 16"]
        ]
      )
      const dryRun = yield* DryRun.DryRun
      assert.deepStrictEqual(yield* dryRun.queued, [])
    })
  )
})

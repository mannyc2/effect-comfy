/**
 * Testing your own code that calls ComfyUI, with no ComfyUI running.
 *
 * `FakeComfy.layerClient` is a `ComfyClient` connected to a small ComfyUI
 * that lives in the test's memory: the same routes and WebSocket events that
 * effect-comfy uses, a few node classes, a model in each folder, and a saved
 * workflow, `txt2img.json`. It opens no server and no socket, and the client
 * reports what it would report from ComfyUI, so these tests run your service
 * as production does.
 *
 * Left to itself, the fake decides what a prompt does from the node classes
 * in its workflow: a `BadNode` is rejected, a `Waits` node stays queued until
 * the test calls `release`, an `Interrupted` node ends as interrupted, and
 * anything else succeeds with one image, `FakeComfy.imageBytes`. With
 * `FakeComfy.layerClientWith`, the test decides instead, with `onPrompt`.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Schema } from "effect"
import { type ComfyClient } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import { CoverFailed, Covers, layer as coversLayer } from "../src/10-test-your-code.ts"

/**
 * Your service, saved workflow `workflow`, on a fake ComfyUI's client.
 * `provideMerge` keeps the fake's services visible to the tests, so a test
 * can read `FakeComfy.Fake`, the handle tests use to look inside, as well as
 * call `Covers`.
 */
const coversOn = (
  workflow: string,
  fake: Layer.Layer<FakeComfy.Fake | ComfyClient.ComfyClient>
): Layer.Layer<Covers | FakeComfy.Fake | ComfyClient.ComfyClient> =>
  coversLayer({ workflow }).pipe(Layer.provideMerge(fake))

// The workflows the service queued, oldest first, each node read as an
// `ApiNode` so a test can look at its inputs.
const Nodes = Schema.Record(Schema.String, ApiWorkflow.ApiNode)
const queued = Effect.gen(function* () {
  const fake = yield* FakeComfy.Fake
  return yield* Effect.forEach(yield* fake.submittedWorkflows, (workflow) =>
    Schema.decodeUnknownEffect(Nodes)(workflow)
  )
})

// `buildPerTest` starts a fresh fake for each test, so no test sees
// another's prompts.
layer(coversOn("txt2img.json", FakeComfy.layerClient), { buildPerTest: true })("10-test-your-code", (it) => {
  it.effect("returns the image ComfyUI made", () =>
    Effect.gen(function* () {
      const covers = yield* Covers
      const image = yield* covers.make("Night Drive")
      assert.deepStrictEqual(image, FakeComfy.imageBytes)
    })
  )

  it.effect("puts the title in the prompt it queues", () =>
    Effect.gen(function* () {
      const covers = yield* Covers
      yield* covers.make("Night Drive")
      const [workflow] = yield* queued
      // The saved workflow's settings map `prompt` to node 6's text.
      assert.include(workflow?.["6"]?.inputs["text"], 'album cover for "Night Drive"')
    })
  )

  it.effect("draws a new seed each time, so two covers differ", () =>
    Effect.gen(function* () {
      const covers = yield* Covers
      yield* covers.make("Night Drive")
      yield* covers.make("Night Drive")
      // KSampler, node 3, holds the seed.
      const [first, second] = Array.map(yield* queued, (workflow) => workflow["3"]?.inputs["seed"])
      assert.notStrictEqual(first, second)
    })
  )
})

// A layer built per test can be given other options: here, a workflow the
// fake does not have, to check what your app is told when that happens.
layer(coversOn("missing.json", FakeComfy.layerClient), { buildPerTest: true })(
  "10-test-your-code, without the workflow",
  (it) => {
    it.effect("fails with its own error, saying why", () =>
      Effect.gen(function* () {
        const covers = yield* Covers
        const error = yield* Effect.flip(covers.make("Night Drive"))
        assert.instanceOf(error, CoverFailed)
        assert.strictEqual(error.reason, 'ComfyUI has no saved workflow "missing.json"')
        // Nothing was queued.
        assert.deepStrictEqual(yield* queued, [])
      })
    )
  }
)

// `onPrompt` decides what each prompt does: here, the sampler, node 3, runs
// out of memory, as on a GPU too small for the workflow.
const OutOfMemory = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Fail.make({
        nodeId: "3",
        exceptionType: "torch.OutOfMemoryError",
        message: "CUDA out of memory"
      })
    )
})

layer(coversOn("txt2img.json", OutOfMemory), { buildPerTest: true })("10-test-your-code, out of memory", (it) => {
  it.effect("says which node failed, and why", () =>
    Effect.gen(function* () {
      const covers = yield* Covers
      const error = yield* Effect.flip(covers.make("Night Drive"))
      assert.strictEqual(error.reason, "node 3 failed: CUDA out of memory")
    })
  )
})

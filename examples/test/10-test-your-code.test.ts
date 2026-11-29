/**
 * Testing your own code that calls ComfyUI, with no ComfyUI running.
 *
 * `FakeComfy.layer` serves a small ComfyUI in the test process: the same
 * routes and WebSocket events that effect-comfy uses, a few node classes,
 * a model in each folder, and a saved workflow, `txt2img.json`. The client
 * connects to it as it would to ComfyUI, so these tests run your service
 * exactly as production does, only against a different server.
 *
 * What a prompt does there depends on the node classes in its workflow: a
 * `BadNode` is rejected, a `Waits` node stays queued until the test calls
 * `release`, an `Interrupted` node ends as interrupted, and anything else
 * succeeds with one image, `FakeComfy.imageBytes`.
 */
import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Ref, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import { CoverFailed, Covers, layer as coversLayer } from "../src/10-test-your-code.ts"

/**
 * Your service on a client connected to the fake. Read from the bottom up:
 *
 * - `NodeHttpServer.layerTest` is an HTTP server on a free port of 127.0.0.1,
 *   with an `HttpClient` pointed at it.
 * - `FakeComfy.layer` serves ComfyUI on that server, and provides the
 *   `ComfyConnection` that reaches it, plus `FakeComfy.Fake`, the handle
 *   tests use to look inside.
 * - `ComfyClient.layerFromConnection` is the client on that connection,
 *   which is what your service asks for.
 *
 * `provideMerge` keeps each layer's services visible to the tests, so a test
 * can read `FakeComfy.Fake` as well as call `Covers`.
 */
const Env = coversLayer({ workflow: "txt2img.json" }).pipe(
  Layer.provideMerge(ComfyClient.layerFromConnection),
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(NodeHttpServer.layerTest)
)

// The workflows the service queued with `POST /prompt`, oldest first, each
// node read as an `ApiNode` so a test can look at its inputs.
const PromptBody = Schema.Struct({ prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode) })
const queued = Effect.gen(function* () {
  const fake = yield* FakeComfy.Fake
  const posts = Array.filter(yield* Ref.get(fake.posts), (post) => post.path === "/prompt")
  return yield* Effect.forEach(posts, (post) =>
    Effect.map(Schema.decodeUnknownEffect(PromptBody)(post.body), (body) => body.prompt)
  )
})

// `buildPerTest` starts a fresh fake for each test, so no test sees
// another's prompts.
layer(Env, { buildPerTest: true })("10-test-your-code", (it) => {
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
layer(
  coversLayer({ workflow: "missing.json" }).pipe(
    Layer.provideMerge(ComfyClient.layerFromConnection),
    Layer.provideMerge(FakeComfy.layer),
    Layer.provideMerge(NodeHttpServer.layerTest)
  ),
  { buildPerTest: true }
)("10-test-your-code, without the workflow", (it) => {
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
})

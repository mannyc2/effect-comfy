import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer, Option, Stream } from "effect"
import { AsyncResult, Reactivity } from "effect/reactivity"
import { Query } from "effect/ui"
import { ComfyClient, ComfyError, ComfySchema, PromptState } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { ComfyDataLayer, LiveQueue, PromptProgress, SystemStats } from "../src/index.ts"

const FakeEnv = Layer.mergeAll(
  ComfyDataLayer.pipe(Layer.provideMerge(ComfyClient.layerFromConnection)),
  Query.layer(),
  Reactivity.layer
).pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provide(Layer.merge(NodeHttpServer.layerTest, NodeSocket.layerWebSocketConstructor))
)

layer(FakeEnv, { buildPerTest: true })("ComfyDataLayer against FakeComfy", (it) => {
  it.effect("loads SystemStats and streams LiveQueue snapshots", () =>
    Effect.gen(function* () {
      const stats = yield* SystemStats.get({})
      assert.strictEqual(stats.system.os, "posix")
      assert.isAtLeast(stats.devices.length, 1)

      const queue = yield* LiveQueue.get({})
      assert.strictEqual(queue.remaining, 0)
      assert.deepStrictEqual(queue.running, [])
      assert.deepStrictEqual(queue.pending, [])
    })
  )

  it.effect("folds WatchPrompt into PromptProgress snapshots", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const workflow = {
        "3": { class_type: "KSampler", inputs: { seed: 7 } },
        "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
      }
      yield* comfy("QueuePrompt", { workflow, promptId })

      const first = yield* PromptProgress.get({ promptId })
      assert.strictEqual(first.promptId, promptId)

      const latest = yield* PromptProgress.changes({ promptId }).pipe(
        Stream.filter((result) => AsyncResult.isSuccess(result) && PromptState.guards.Succeeded(result.value)),
        Stream.take(1),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(latest))

      const missing = yield* Effect.flip(PromptProgress.get({ promptId: ComfySchema.PromptId.make("missing") }))
      assert.instanceOf(missing, ComfyError.PromptNotFound)
    })
  )
})

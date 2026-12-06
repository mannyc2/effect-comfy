import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Option, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolError,
  PoolRouting,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const workflow = {
  "1": { class_type: "KSampler", inputs: { seed: 1 } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
}

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    connection: Context.get(context, ComfyConnection.ComfyConnection)
  }))
)

layer(PlatformLayer, { buildPerTest: true })("ComfyPool (in-process multi-backend)", (it) => {
  it.effect("runs PoolClient and location-transparent ComfyClient over N GPUs without an HTTP/WS host", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const seenAffinities: Array<string | undefined> = []

      const recordingRouter = Layer.succeed(
        ComfyRouter.ComfyRouter,
        ComfyRouter.ComfyRouter.of({
          route: (req, candidates) =>
            Effect.sync(() => {
              seenAffinities.push(req.affinityKey)
            }).pipe(
              Effect.andThen(ComfyRouter.filterEligible(req, candidates)),
              Effect.map((eligible) => Array.map(eligible, (snap) => snap.id))
            )
        })
      )

      const poolLayer = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl }, tags: ["a100", "flux"] },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl }, tags: ["4090"] }
        },
        { healthCheckInterval: false }
      )
      const directoryLayer = PromptDirectory.layerMemory()
      const shared = Layer.mergeAll(poolLayer, directoryLayer, recordingRouter)

      const ctx = yield* Layer.build(
        Layer.mergeAll(ComfyPool.layerClient(), ComfyPool.layerComfyClient()).pipe(Layer.provideMerge(shared))
      )

      const pool = Context.get(ctx, ComfyPool.PoolClient)
      const comfy = Context.get(ctx, ComfyClient.ComfyClient)
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const directory = Context.get(ctx, PromptDirectory.PromptDirectory)

      // Unscoped GetSystemStats fails with typed BackendRequired on PoolClient and HTTP 400 on ComfyClient.
      const typedReq = yield* Effect.flip(pool("GetSystemStats", undefined))
      assert.instanceOf(typedReq, PoolError.BackendRequired)
      assert.deepStrictEqual(typedReq.availableBackends, [gpu0, gpu1])

      const comfyReq = yield* Effect.flip(comfy("GetSystemStats", undefined))
      assert.instanceOf(comfyReq, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyReq.status, 400)

      // Unknown backend fails with typed UnknownBackend on PoolClient and HTTP 404 on ComfyClient.
      const typedUnknown = yield* Effect.flip(pool("GetSystemStats", undefined).pipe(PoolRouting.withBackend("gpu-99")))
      assert.instanceOf(typedUnknown, PoolError.UnknownBackend)

      const comfyUnknown = yield* Effect.flip(
        comfy("GetSystemStats", undefined).pipe(PoolRouting.withBackend("gpu-99"))
      )
      assert.instanceOf(comfyUnknown, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyUnknown.status, 404)

      // Unmatched tags fail with NoAvailableBackend on PoolClient and HTTP 503 on ComfyClient.
      const typedTags = yield* Effect.flip(pool("QueuePrompt", { workflow }).pipe(PoolRouting.withTags(["h200"])))
      assert.instanceOf(typedTags, PoolError.NoAvailableBackend)

      const comfyTags = yield* Effect.flip(comfy("QueuePrompt", { workflow }).pipe(PoolRouting.withTags(["h200"])))
      assert.instanceOf(comfyTags, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyTags.status, 503)

      // Pinned targeting works for both Effect and streaming calls.
      const stats = yield* comfy("GetSystemStats", undefined).pipe(PoolRouting.withBackend("gpu-1"))
      assert.strictEqual(stats.system.os, "posix")

      // Affinity header propagates on both unary Effect and streaming Run in-process.
      const queued = yield* comfy("QueuePrompt", { workflow }).pipe(
        PoolRouting.withTags(["flux"]),
        PoolRouting.withAffinity("ckpt:flux")
      )
      const owner = yield* directory.get(queued.promptId)
      assert.isTrue(Option.exists(owner, (entry) => entry.backendId === gpu0))

      const events = yield* comfy("Run", { workflow }).pipe(PoolRouting.withAffinity("ckpt:stream"), Stream.runCollect)
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.include(seenAffinities, "ckpt:flux")
      assert.include(seenAffinities, "ckpt:stream")

      // Draining gpu-0 steers subsequent pooled calls to gpu-1 in-process.
      yield* backends.drain(gpu0)
      const afterDrain = yield* comfy("QueuePrompt", { workflow })
      const secondOwner = yield* directory.get(afterDrain.promptId)
      assert.isTrue(Option.exists(secondOwner, (entry) => entry.backendId === gpu1))
    }).pipe(Effect.scoped)
  )
})

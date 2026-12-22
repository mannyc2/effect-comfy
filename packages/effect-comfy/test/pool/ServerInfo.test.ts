import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Queue, Record, Schema, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, PoolError, PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

// A fake ComfyUI on a port of its own, answering as `options` say.
const fakeBackend = (options: FakeComfy.Options) =>
  Effect.map(Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer))), (context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    url: Context.get(context, ComfyConnection.ComfyConnection).baseUrl
  }))

// A pool of two fake backends, gpu-0 and gpu-1, each answering as its options say.
const twoBackends = (gpu0: FakeComfy.Options, gpu1: FakeComfy.Options) =>
  Effect.gen(function* () {
    const a = yield* fakeBackend(gpu0)
    const b = yield* fakeBackend(gpu1)
    const context = yield* Layer.build(
      Layer.mergeAll(ComfyPool.layerClient(), ComfyPool.layerComfyClient()).pipe(
        Layer.provideMerge(
          ComfyBackends.layer(
            { "gpu-0": { connection: { baseUrl: a.url } }, "gpu-1": { connection: { baseUrl: b.url } } },
            { healthCheckInterval: false }
          )
        )
      )
    )
    return {
      pool: Context.get(context, ComfyPool.PoolClient),
      comfy: Context.get(context, ComfyClient.ComfyClient),
      fakes: [a.fake, b.fake] as const
    }
  })

const { FromOld } = ComfySchema.InputMapping.cases

// gpu-1 runs a custom node that replaces ComfyUI's `ImageBatch` with a class
// of its own, and lists ComfyUI's replacement again.
const gpu1Replacements = {
  ImageBatch: [
    { new_node_id: "BatchImagesNode", input_mapping: [{ new_id: "images.image0", old_id: "image1" }] },
    { new_node_id: "FancyBatch", input_mapping: [{ new_id: "first", old_id: "image1" }] }
  ],
  OldSampler: [{ new_node_id: "NewSampler" }]
}

const isBackendRequiredError = Schema.is(PoolError.BackendRequired)
const isRequestError = Schema.is(ComfyError.ComfyRequestError)

const isBackendRequired = (error: unknown, procedure: string) =>
  isBackendRequiredError(error) && error.procedure === procedure

layer(PlatformLayer, { buildPerTest: true })("ComfyPool server information", (it) => {
  it.effect("reads the features of the backend named, and asks for one in a pool of several", () =>
    Effect.gen(function* () {
      const { comfy, pool } = yield* twoBackends({}, { features: { max_upload_size: 1024 } })
      assert.isTrue(isBackendRequired(yield* Effect.flip(pool("GetFeatures", undefined)), "GetFeatures"))
      const refused = yield* Effect.flip(comfy("GetFeatures", undefined))
      assert.isTrue(isRequestError(refused) && refused.status === 400)
      assert.deepStrictEqual(
        yield* pool("GetFeatures", undefined).pipe(PoolRouting.withBackend("gpu-0")),
        FakeComfy.serverFeatures
      )
      assert.deepStrictEqual(yield* comfy("GetFeatures", undefined).pipe(PoolRouting.withBackend("gpu-1")), {
        max_upload_size: 1024
      })
    }).pipe(Effect.scoped)
  )

  it.effect("merges the node replacements of every backend, each new class once, or reads the one named", () =>
    Effect.gen(function* () {
      const { pool } = yield* twoBackends({}, { nodeReplacements: gpu1Replacements })
      const merged = yield* pool("GetNodeReplacements", undefined)
      assert.deepStrictEqual(Record.keys(merged), [
        "ResizeImagesByLongerEdge",
        "ImageBatch",
        "T2IAdapterLoader",
        "Load3DAnimation",
        "OldSampler"
      ])
      // gpu-0's own `BatchImagesNode` comes first, as gpu-0 does.
      assert.deepStrictEqual(merged["ImageBatch"], [
        {
          newClass: "BatchImagesNode",
          oldWidgets: [],
          inputs: [
            FromOld.make({ input: "images.image0", oldInput: "image1" }),
            FromOld.make({ input: "images.image1", oldInput: "image2" })
          ],
          outputs: []
        },
        {
          newClass: "FancyBatch",
          oldWidgets: [],
          inputs: [FromOld.make({ input: "first", oldInput: "image1" })],
          outputs: []
        }
      ])
      const pinned = yield* pool("GetNodeReplacements", undefined).pipe(PoolRouting.withBackend("gpu-1"))
      assert.deepStrictEqual(Record.keys(pinned), ["ImageBatch", "OldSampler"])
    }).pipe(Effect.scoped)
  )

  it.effect("follows the log of the backend named, and asks for one in a pool of several", () =>
    Effect.gen(function* () {
      const { comfy, fakes, pool } = yield* twoBackends({}, {})
      const unpinned = yield* Effect.flip(Stream.runDrain(pool("SubscribeLogs", {})))
      assert.isTrue(isBackendRequired(unpinned, "SubscribeLogs"))
      const [gpu0, gpu1] = fakes
      yield* gpu1.log("held\n")
      const logs = yield* Stream.toQueue(
        comfy("SubscribeLogs", { backlog: true }).pipe(PoolRouting.withBackend("gpu-1")),
        {
          capacity: "unbounded"
        }
      )
      assert.deepStrictEqual(
        Array.map(yield* Queue.takeN(logs, 1), (entry) => entry.text),
        ["held\n"]
      )
      yield* Stream.runHead(Stream.filter(gpu1.logSubscribers, (ids) => ids.length === 1))
      yield* gpu0.log("from gpu-0\n")
      yield* gpu1.log("from gpu-1\n")
      assert.deepStrictEqual(
        Array.map(yield* Queue.takeN(logs, 1), (entry) => entry.text),
        ["from gpu-1\n"]
      )
    }).pipe(Effect.scoped)
  )
})

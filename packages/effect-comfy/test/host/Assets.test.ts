/** The Assets API through the hosts: every procedure, as a remote client calls it. */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Context, Effect, Layer, Option, Stream, String } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { ClusterClient, ClusterRpcs, MultiHost } from "../../src/host/index.ts"
import { ComfyBackends, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { hostThrough, nodeHttpServer } from "../FakeComfyNode.ts"
import { listen } from "../listen.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const nobody = ComfySchema.AssetId.make("00000000-0000-4000-8000-000000000000")
const token = FakeComfy.token

const makeFake = (options: FakeComfy.Options) =>
  Effect.map(Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer))), (context) =>
    Context.get(context, ComfyConnection.ComfyConnection)
  )

const withAssets: FakeComfy.Options = { assets: true, assetHashing: true }

const clientOf = <E, R>(remote: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
  Effect.map(Layer.build(remote), (context) => Context.get(context, ComfyClient.ComfyClient))

// Calls every asset procedure, and leaves no asset behind.
const roundTrip = Effect.fnUntraced(function* (comfy: ComfyClient.ComfyClient["Service"]) {
  const made = yield* comfy("UploadAsset", {
    content: FakeComfy.imageBytes,
    filename: "cat.png",
    tags: ["input", "pet"],
    userMetadata: { rating: 5 }
  })
  assert.isTrue(made.createdNew)
  const { id } = made
  const hash = yield* Effect.fromNullishOr(made.hash)
  assert.isTrue(yield* comfy("HasAssetHash", { hash }))
  const again = yield* comfy("CreateAssetFromHash", { hash, name: "again", tags: ["pet"] })
  const listed = yield* comfy("ListAssets", { tagsAll: ["pet"], sortBy: "name", sortOrder: "asc" })
  assert.deepStrictEqual(
    Array.map(listed.assets, (asset) => asset.id),
    [again.id, id]
  )

  assert.isTrue(Bytes.Equivalence(yield* comfy("GetAssetContent", { id }), FakeComfy.imageBytes))
  const chunks = yield* Stream.runCollect(comfy("GetAssetContentStream", { id }))
  assert.isTrue(Bytes.Equivalence(Bytes.concat(chunks), FakeComfy.imageBytes))

  const updated = yield* comfy("UpdateAsset", { id, name: "Tom", previewId: again.id, userMetadata: { rating: 4 } })
  assert.deepStrictEqual([updated.name, updated.previewId, updated.userMetadata], ["Tom", again.id, { rating: 4 }])
  assert.deepStrictEqual(yield* comfy("AddAssetTags", { id, tags: ["pet", "grey"] }), {
    added: ["grey"],
    alreadyPresent: ["pet"],
    totalTags: ["grey", "input", "pet", "uploaded"]
  })
  assert.deepStrictEqual((yield* comfy("RemoveAssetTags", { id, tags: ["grey"] })).removed, ["grey"])
  assert.deepStrictEqual((yield* comfy("ListAssetTags", { prefix: "pet" })).tags, [{ name: "pet", count: 2 }])
  assert.deepStrictEqual(yield* comfy("RefineAssetTags", { tagsAll: ["pet"], limit: 2 }), [
    { name: "pet", count: 2 },
    { name: "input", count: 1 }
  ])
  assert.strictEqual((yield* comfy("GetAsset", { id })).name, "Tom")

  yield* comfy("DeleteAsset", { id: again.id })
  yield* comfy("DeleteAsset", { id })
  const gone = yield* Effect.flip(comfy("GetAsset", { id }))
  assert.deepStrictEqual<unknown>(gone, new ComfyError.AssetNotFound({ id }))
  const goneStream = yield* Effect.flip(Stream.runDrain(comfy("GetAssetContentStream", { id })))
  assert.deepStrictEqual<unknown>(goneStream, new ComfyError.AssetNotFound({ id }))

  // Run outputs carry the asset id through the host on Run, GetHistory, and GetJob.
  const events = yield* Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
  const promptId = Option.getOrThrow(
    Array.findFirst(events, (event) =>
      ComfySchema.RunEvent.guards.Queued(event) ? Option.some(event.promptId) : Option.none()
    )
  )
  const outputs = Option.getOrThrow(
    Array.findFirst(events, (event) =>
      ComfySchema.RunEvent.guards.Succeeded(event) ? Option.some(event.outputs) : Option.none()
    )
  )
  const [image] = ComfySchema.imagesOf(outputs)
  assert.isDefined(image?.id)
  const [history] = yield* comfy("GetHistory", { promptId })
  assert.strictEqual(ComfySchema.imagesOf(history?.outputs ?? {})[0]?.id, image.id)
  const job = yield* comfy("GetJob", { jobId: promptId })
  assert.strictEqual(job.previewOutput?.id, image.id)
  assert.strictEqual(ComfySchema.imagesOf(job.outputs ?? {})[0]?.id, image.id)
  yield* comfy("DeleteAsset", { id: image.id })
})

layer(PlatformLayer, { buildPerTest: true })("ComfyHost assets", (it) => {
  it.effect("serves every asset procedure over a WebSocket and over HTTP", () =>
    Effect.gen(function* () {
      const connection = Layer.succeed(ComfyConnection.ComfyConnection, yield* makeFake(withAssets))
      const socketHost = yield* Layer.build(hostThrough(connection))
      const httpHost = yield* Layer.build(hostThrough(connection, { protocol: "http" }))
      const socketUrl = yield* FakeComfy.hostUrl.pipe(Effect.provideContext(socketHost))
      const httpUrl = String.replace(yield* FakeComfy.hostUrl.pipe(Effect.provideContext(httpHost)), /^ws/, "http")
      yield* roundTrip(yield* clientOf(ComfyClient.layerRemote({ url: socketUrl, token })))
      yield* roundTrip(yield* clientOf(ComfyClient.layerRemoteHttp({ url: httpUrl, token })))
    }).pipe(Effect.scoped)
  )

  it.effect("says why ComfyUI refused by its code, and keeps ComfyUI's own words off the wire", () =>
    Effect.gen(function* () {
      const connection = Layer.succeed(ComfyConnection.ComfyConnection, yield* makeFake(withAssets))
      const host = yield* Layer.build(hostThrough(connection))
      const comfy = yield* clientOf(
        ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl.pipe(Effect.provideContext(host)), token })
      )
      const refused = yield* Effect.flip(comfy("ListAssets", { after: "not a cursor" }))
      assert.deepStrictEqual<unknown>(refused, new ComfyError.AssetRefused({ code: "INVALID_CURSOR" }))
    }).pipe(Effect.scoped)
  )

  it.effect("says the Assets API is off", () =>
    Effect.gen(function* () {
      const host = yield* Layer.build(hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, yield* makeFake({}))))
      const comfy = yield* clientOf(
        ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl.pipe(Effect.provideContext(host)), token })
      )
      const off = yield* Effect.flip(comfy("ListAssets", {}))
      assert.deepStrictEqual<unknown>(off, new ComfyError.AssetsDisabled({ feature: "assets" }))
    }).pipe(Effect.scoped)
  )
})

const gpu1 = PoolSchema.BackendId.make("gpu-1")

layer(PlatformLayer, { buildPerTest: true })("MultiHost assets", (it) => {
  it.effect("serves every asset procedure, routed by the pool or pinned to a backend", () =>
    Effect.gen(function* () {
      const [first, second] = [yield* makeFake(withAssets), yield* makeFake(withAssets)]
      const backends = ComfyBackends.layer({
        "gpu-0": { connection: { baseUrl: first.baseUrl } },
        "gpu-1": { connection: { baseUrl: second.baseUrl } }
      })
      const host = yield* Layer.build(
        HttpRouter.serve(MultiHost.layer({ token }), { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provide(backends),
          Layer.provideMerge(nodeHttpServer)
        )
      )
      const url = yield* FakeComfy.hostUrl.pipe(Effect.provideContext(host))
      const pinned = String.replace(url, /\/rpc$/, "/backends/gpu-1/rpc")
      const pooled = yield* clientOf(ClusterClient.layerComfyClient({ url, token }))
      yield* roundTrip(pooled)
      yield* roundTrip(yield* clientOf(ComfyClient.layerRemote({ url: pinned, token })))

      // An asset of one backend is found from the pool, and missing from the other.
      const made = yield* pooled("UploadAsset", {
        content: new TextEncoder().encode("a dog"),
        filename: "dog.txt",
        tags: ["input"]
      }).pipe(PoolRouting.withBackend("gpu-1"))
      assert.strictEqual((yield* pooled("GetAsset", { id: made.id })).name, "dog.txt")
      const elsewhere = yield* Effect.flip(pooled("GetAsset", { id: made.id }).pipe(PoolRouting.withBackend("gpu-0")))
      assert.deepStrictEqual<unknown>(elsewhere, new ComfyError.AssetNotFound({ id: made.id }))
      const missing = yield* Effect.flip(pooled("DeleteAsset", { id: nobody }))
      assert.deepStrictEqual<unknown>(missing, new ComfyError.AssetNotFound({ id: nobody }))
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates the backends key for an admin's change, in the app's Reactivity", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* makeFake({})
      const context = yield* Layer.build(
        Layer.merge(ClusterClient.layerControl, Reactivity.layer).pipe(
          Layer.provide(ComfyBackends.layer({ "gpu-1": { connection: { baseUrl } } }, { healthCheckInterval: false }))
        )
      )
      const control = Context.get(context, ClusterClient.ClusterControl)
      const { backends } = ClusterRpcs.ReactivityKeys
      const { woken } = yield* listen(Context.get(context, Reactivity.Reactivity), [backends])
      yield* control("DrainBackend", { backendId: gpu1 })
      yield* control("UndrainBackend", { backendId: gpu1 })
      assert.deepStrictEqual(yield* woken, { [backends]: 2 })
      assert.isTrue(Option.isSome(Array.head(yield* control("ListBackends", undefined))))
      assert.deepStrictEqual(yield* woken, {})
    }).pipe(Effect.scoped)
  )
})

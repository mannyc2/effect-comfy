/** The Assets API over several backends, each with an asset database of its own. */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Context, Effect, Layer, Option, Queue, Record, Ref, Stream, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientResponse } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { Reactivity } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyRpcs, ComfySchema } from "../../src/index.ts"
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
import { listen } from "../listen.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const { allReactivityKeys, ReactivityKeys } = ComfyRpcs
const { assets, assetTags, connection, history, objectInfo, queue, systemStats, vram } = ReactivityKeys

const bytesOf = (text: string) => new TextEncoder().encode(text)
const nobody = ComfySchema.AssetId.make("00000000-0000-4000-8000-000000000000")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

// Ranks the backends as the pool lists them, so gpu-0 is asked first.
const inOrder = Layer.succeed(
  ComfyRouter.ComfyRouter,
  ComfyRouter.ComfyRouter.of({
    usesAffinity: false,
    route: (request, candidates) =>
      Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) =>
        Array.map(eligible, (snapshot) => snapshot.id)
      )
  })
)

const fakeBackend = (options: FakeComfy.Options) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer)))
    const { baseUrl } = Context.get(context, ComfyConnection.ComfyConnection)
    const own = yield* Layer.build(ComfyClient.layer({ baseUrl }))
    // `own` is a client past the pool, which the pool hears nothing of.
    return { baseUrl, fake: Context.get(context, FakeComfy.Fake), own: Context.get(own, ComfyClient.ComfyClient) }
  })

const withAssets: FakeComfy.Options = { assets: true, assetHashing: true }

const poolOf = Effect.fnUntraced(function* (gpu0Options: FakeComfy.Options, gpu1Options: FakeComfy.Options) {
  const first = yield* fakeBackend(gpu0Options)
  const second = yield* fakeBackend(gpu1Options)
  const backends = ComfyBackends.layer(
    { "gpu-0": { connection: { baseUrl: first.baseUrl } }, "gpu-1": { connection: { baseUrl: second.baseUrl } } },
    { healthCheckInterval: false }
  )
  const context = yield* Layer.build(
    Layer.mergeAll(ComfyPool.layerClient(), ComfyPool.layerComfyClient(), Reactivity.layer).pipe(
      Layer.provideMerge(Layer.mergeAll(backends, PromptDirectory.layerMemory(), inOrder))
    )
  )
  return {
    pool: Context.get(context, ComfyPool.PoolClient),
    comfy: Context.get(context, ComfyClient.ComfyClient),
    reactivity: Context.get(context, Reactivity.Reactivity),
    first,
    second
  }
})

// An upload whose bytes are its name, so different names are different files.
const uploading = (filename: string) => ({ content: bytesOf(filename), filename, tags: ["input"] })

const names = (page: ComfySchema.AssetsPage) => Array.map(page.assets, (asset) => asset.name)

layer(PlatformLayer, { buildPerTest: true })("ComfyPool assets", (it) => {
  it.effect("finds the backend that has an asset, for each procedure that names one", () =>
    Effect.gen(function* () {
      const { comfy, pool, second } = yield* poolOf(withAssets, withAssets)
      const { createdNew, ...made } = yield* second.own("UploadAsset", uploading("cat.txt"))
      assert.isTrue(createdNew)
      const { id } = made
      assert.deepStrictEqual(yield* pool("GetAsset", { id }), made)
      assert.deepStrictEqual(yield* comfy("GetAsset", { id }), made)
      assert.deepStrictEqual(yield* pool("GetAssetContent", { id }), bytesOf("cat.txt"))
      const chunks = yield* Stream.runCollect(comfy("GetAssetContentStream", { id }))
      assert.deepStrictEqual(Bytes.concat(chunks), bytesOf("cat.txt"))
      assert.strictEqual((yield* pool("UpdateAsset", { id, name: "renamed.txt" })).name, "renamed.txt")
      assert.deepStrictEqual((yield* pool("AddAssetTags", { id, tags: ["pet"] })).added, ["pet"])
      assert.deepStrictEqual((yield* pool("RemoveAssetTags", { id, tags: ["pet"] })).removed, ["pet"])

      // A backend named is the only one asked.
      const elsewhere = yield* Effect.flip(pool("GetAsset", { id }).pipe(PoolRouting.withBackend("gpu-0")))
      assert.deepStrictEqual<unknown>(elsewhere, new ComfyError.AssetNotFound({ id }))

      yield* pool("DeleteAsset", { id })
      for (const missing of [id, nobody]) {
        const error = yield* Effect.flip(pool("DeleteAsset", { id: missing }))
        assert.deepStrictEqual<unknown>(error, new ComfyError.AssetNotFound({ id: missing }))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("lists the assets and tags of every backend as one", () =>
    Effect.gen(function* () {
      const { comfy, first, pool, second } = yield* poolOf(withAssets, withAssets)
      for (const [backend, filename] of [
        [first, "a"],
        [second, "bb"],
        [first, "ccc"],
        [second, "dddd"]
      ] as const) {
        yield* backend.own("UploadAsset", { ...uploading(filename), tags: ["input", `of-${filename}`] })
      }
      const bySize = yield* pool("ListAssets", { sortBy: "size", sortOrder: "asc" })
      assert.deepStrictEqual([names(bySize), bySize.total, bySize.hasMore], [["a", "bb", "ccc", "dddd"], 4, false])
      const largest = yield* comfy("ListAssets", { sortBy: "size", limit: 3 })
      assert.deepStrictEqual(
        [names(largest), largest.total, largest.hasMore, largest.nextCursor],
        [["dddd", "ccc", "bb"], 4, true, undefined]
      )

      // What comes after the first page is one backend's to say.
      const second2 = yield* Effect.flip(pool("ListAssets", { offset: 2 }))
      assert.instanceOf(second2, PoolError.BackendRequired)
      const page = yield* pool("ListAssets", { limit: 1 }).pipe(PoolRouting.withBackend("gpu-1"))
      assert.isDefined(page.nextCursor)
      const rest = yield* pool("ListAssets", { limit: 1, after: page.nextCursor }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      assert.strictEqual(rest.total, 2)

      const tags = yield* pool("ListAssetTags", { limit: 3 })
      assert.deepStrictEqual(tags, {
        tags: [
          { name: "input", count: 4 },
          { name: "uploaded", count: 4 },
          { name: "of-a", count: 1 }
        ],
        total: 6,
        hasMore: true
      })
      const named = yield* comfy("ListAssetTags", { prefix: "of-", sortBy: "name_asc", offset: 2 })
      assert.deepStrictEqual([Array.map(named.tags, (tag) => tag.name), named.total], [["of-ccc", "of-dddd"], 4])

      const refined = yield* pool("RefineAssetTags", { tagsAll: ["input"], limit: 3 })
      assert.deepStrictEqual(refined, [
        { name: "input", count: 4 },
        { name: "uploaded", count: 4 },
        { name: "of-a", count: 1 }
      ])
      const refinedPinned = yield* pool("RefineAssetTags", { tagsAny: ["of-bb", "of-dddd"] }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      assert.deepStrictEqual(refinedPinned, [
        { name: "input", count: 2 },
        { name: "uploaded", count: 2 },
        { name: "of-bb", count: 1 },
        { name: "of-dddd", count: 1 }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("counts a refined tag over every backend before it takes the most used", () =>
    Effect.gen(function* () {
      const { first, pool, second } = yield* poolOf(withAssets, withAssets)
      // "both" is second on each backend, and first over the two.
      const files = [
        [first, "one"],
        [second, "two"]
      ] as const
      for (const [backend, own] of files) {
        for (const [i, tags] of [[own, "both"], [own, "both"], [own]].entries()) {
          yield* backend.own("UploadAsset", { ...uploading(`${own}-${i}`), tags: ["input", ...tags] })
        }
      }
      assert.deepStrictEqual(yield* pool("RefineAssetTags", { limit: 3 }), [
        { name: "input", count: 6 },
        { name: "uploaded", count: 6 },
        { name: "both", count: 4 }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("makes an asset from a hash on a backend that has the bytes", () =>
    Effect.gen(function* () {
      const { pool, second } = yield* poolOf(withAssets, withAssets)
      const made = yield* second.own("UploadAsset", uploading("cat.txt"))
      const hash = Option.getOrThrow(Option.fromUndefinedOr(made.hash))
      assert.isTrue(yield* pool("HasAssetHash", { hash }))
      const again = yield* pool("CreateAssetFromHash", { hash, name: "again" })
      assert.strictEqual((yield* second.own("GetAsset", { id: again.id })).name, "again")

      // One backend asked for by name says it does not have them.
      const miss = new ComfyError.AssetBlobNotFound({ hash })
      const pinned = pool("CreateAssetFromHash", { hash }).pipe(PoolRouting.withBackend("gpu-0"))
      assert.deepStrictEqual<unknown>(yield* Effect.flip(pinned), miss)
      yield* second.fake.clearUploads
      assert.isFalse(yield* pool("HasAssetHash", { hash }))
      assert.deepStrictEqual<unknown>(yield* Effect.flip(pool("CreateAssetFromHash", { hash })), miss)
    }).pipe(Effect.scoped)
  )

  it.effect("uploads to one backend, that of the preview when there is one", () =>
    Effect.gen(function* () {
      const { first, pool, second } = yield* poolOf(withAssets, withAssets)
      const cover = yield* second.own("UploadAsset", uploading("cover.png"))
      const plain = yield* pool("UploadAsset", uploading("plain.txt"))
      const covered = yield* pool("UploadAsset", { ...uploading("covered.bin"), previewId: cover.id })
      assert.strictEqual(covered.previewId, cover.id)
      assert.deepStrictEqual(names(yield* first.own("ListAssets", {})), [plain.name])
      assert.deepStrictEqual(names(yield* second.own("ListAssets", {})), [covered.name, cover.name])
      const refused = yield* Effect.flip(pool("UploadAsset", { ...uploading("x.txt"), previewId: nobody }))
      assert.instanceOf(refused, ComfyError.AssetRefused)
    }).pipe(Effect.scoped)
  )

  it.effect("passes over a backend whose Assets API is off", () =>
    Effect.gen(function* () {
      const { pool, second } = yield* poolOf({}, withAssets)
      const made = yield* pool("UploadAsset", uploading("cat.txt"))
      const hash = Option.getOrThrow(Option.fromUndefinedOr(made.hash))
      assert.strictEqual((yield* second.own("GetAsset", { id: made.id })).name, "cat.txt")
      assert.strictEqual((yield* pool("GetAsset", { id: made.id })).name, "cat.txt")
      assert.deepStrictEqual(names(yield* pool("ListAssets", {})), ["cat.txt"])
      assert.strictEqual((yield* pool("ListAssetTags", {})).total, 2)
      assert.deepStrictEqual(yield* pool("RefineAssetTags", { tagsAll: ["input"] }), [
        { name: "input", count: 1 },
        { name: "uploaded", count: 1 }
      ])
      assert.isTrue(yield* pool("HasAssetHash", { hash }))
      assert.strictEqual((yield* pool("CreateAssetFromHash", { hash, name: "b" })).name, "b")
      const missing = yield* Effect.flip(pool("GetAsset", { id: nobody }))
      assert.deepStrictEqual<unknown>(missing, new ComfyError.AssetNotFound({ id: nobody }))
      const refused = yield* Effect.flip(pool("ListAssets", { tagsAll: ["a"], tagsNone: ["a"] }))
      assert.instanceOf(refused, ComfyError.AssetRefused)
      assert.strictEqual(refused.code, "INVALID_TAG_FILTER")
    }).pipe(Effect.scoped)
  )

  it.effect("refuses to report a hash missing when another backend is unreachable", () =>
    Effect.gen(function* () {
      const up = yield* fakeBackend(withAssets)
      const downUrl = new URL("http://127.0.0.1:1")
      const rejectingDown = Layer.effect(
        HttpClient.HttpClient,
        Effect.map(HttpClient.HttpClient, (client) =>
          HttpClient.transform(client, (effect, request) =>
            new URL(request.url).origin === downUrl.origin
              ? Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request, description: "offline" })
                  })
                )
              : effect
          )
        )
      )
      const backends = ComfyBackends.layer(
        { "gpu-0": { connection: { baseUrl: downUrl } }, "gpu-1": { connection: { baseUrl: up.baseUrl } } },
        { healthCheckInterval: false }
      ).pipe(Layer.provide(rejectingDown))
      const context = yield* Layer.build(
        ComfyPool.layerClient().pipe(Layer.provide(Layer.mergeAll(backends, PromptDirectory.layerMemory(), inOrder)))
      )
      const pool = Context.get(context, ComfyPool.PoolClient)
      const unknownHash = ComfySchema.AssetHash.make(`blake3:${String.repeat("0", 64)}`)

      // Neither backend reports the hash, and gpu-0 could not be asked.
      const hasError = yield* Effect.flip(pool("HasAssetHash", { hash: unknownHash }))
      assert.instanceOf(hasError, ComfyError.ComfyRequestError)
      const createError = yield* Effect.flip(pool("CreateAssetFromHash", { hash: unknownHash }))
      assert.instanceOf(createError, ComfyError.ComfyRequestError)

      // Once gpu-1 actually has the bytes, both succeed despite gpu-0 being unreachable.
      const made = yield* up.own("UploadAsset", uploading("present.txt"))
      const presentHash = Option.getOrThrow(Option.fromUndefinedOr(made.hash))
      assert.isTrue(yield* pool("HasAssetHash", { hash: presentHash }))
      const again = yield* pool("CreateAssetFromHash", { hash: presentHash, name: "present-copy.txt" })
      assert.strictEqual(again.name, "present-copy.txt")
    }).pipe(Effect.scoped)
  )

  it.effect("refuses to report a hash missing while a backend's circuit is open", () =>
    Effect.gen(function* () {
      const first = yield* fakeBackend(withAssets)
      const second = yield* fakeBackend(withAssets)
      const breakerLayer = ComfyBackends.layerCircuitBreaker({
        tripPolicy: CircuitBreaker.consecutive(1),
        openDuration: "60 seconds"
      })
      const backends = ComfyBackends.layer(
        { "gpu-0": { connection: { baseUrl: first.baseUrl } }, "gpu-1": { connection: { baseUrl: second.baseUrl } } },
        { healthCheckInterval: false }
      )
      const context = yield* Layer.build(
        ComfyPool.layerClient().pipe(
          Layer.provide(Layer.mergeAll(backends, PromptDirectory.layerMemory(), inOrder)),
          Layer.provideMerge(breakerLayer)
        )
      )
      const pool = Context.get(context, ComfyPool.PoolClient)
      const breaker = Context.get(context, CircuitBreaker.CircuitBreaker)
      yield* Effect.flip(breaker.execute(Effect.fail("a call failed"), { key: ComfyBackends.circuitKey(gpu1) }))

      const hash = ComfySchema.AssetHash.make(`blake3:${String.repeat("0", 64)}`)
      assert.instanceOf(yield* Effect.flip(pool("HasAssetHash", { hash })), PoolError.NoAvailableBackend)
      assert.instanceOf(yield* Effect.flip(pool("CreateAssetFromHash", { hash })), PoolError.NoAvailableBackend)
    }).pipe(Effect.scoped)
  )

  it.effect("says the Assets API is off rather than that an older ComfyUI has no such route", () =>
    Effect.gen(function* () {
      const older = yield* fakeBackend({})
      const off = yield* fakeBackend({})
      const withoutRoute = Layer.effect(
        HttpClient.HttpClient,
        Effect.map(HttpClient.HttpClient, (client) =>
          HttpClient.transform(client, (effect, request) => {
            const url = new URL(request.url)
            return url.origin === older.baseUrl.origin && url.pathname === "/api/assets"
              ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("404: Not Found", { status: 404 })))
              : effect
          })
        )
      )
      const backends = ComfyBackends.layer(
        { "gpu-0": { connection: { baseUrl: older.baseUrl } }, "gpu-1": { connection: { baseUrl: off.baseUrl } } },
        { healthCheckInterval: false }
      ).pipe(Layer.provide(withoutRoute))
      const context = yield* Layer.build(
        ComfyPool.layerClient().pipe(Layer.provide(Layer.mergeAll(backends, PromptDirectory.layerMemory(), inOrder)))
      )
      const error = yield* Effect.flip(Context.get(context, ComfyPool.PoolClient)("ListAssets", {}))
      assert.deepStrictEqual<unknown>(error, new ComfyError.AssetsDisabled({ feature: "assets" }))
    }).pipe(Effect.scoped)
  )

  it.effect(
    "enforces draining and routing tags on unpinned UploadAsset and CreateAssetFromHash in a 1-backend pool",
    () =>
      Effect.gen(function* () {
        const only = yield* fakeBackend(withAssets)
        const gpu0 = PoolSchema.BackendId.make("gpu-0")
        const made = yield* only.own("UploadAsset", uploading("seed.txt"))
        const hash = Option.getOrThrow(Option.fromUndefinedOr(made.hash))
        const backendsLayer = ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: only.baseUrl }, tags: ["a100"] } },
          { healthCheckInterval: false }
        )
        const context = yield* Layer.build(
          ComfyPool.layerClient().pipe(
            Layer.provideMerge(Layer.mergeAll(backendsLayer, PromptDirectory.layerMemory(), inOrder))
          )
        )
        const backends = Context.get(context, ComfyBackends.ComfyBackends)
        const pool = Context.get(context, ComfyPool.PoolClient)

        // Unmatched routing tags are rejected even in a 1-backend pool.
        const wrongTagUpload = yield* Effect.flip(
          pool("UploadAsset", uploading("tagged.txt")).pipe(PoolRouting.withTags(["missing"]))
        )
        assert.instanceOf(wrongTagUpload, PoolError.NoAvailableBackend)
        const wrongTagFromHash = yield* Effect.flip(
          pool("CreateAssetFromHash", { hash }).pipe(PoolRouting.withTags(["missing"]))
        )
        assert.instanceOf(wrongTagFromHash, PoolError.NoAvailableBackend)

        // Draining rejects unpinned writes, while explicit pinning still reaches gpu-0.
        yield* backends.drain(gpu0)
        assert.instanceOf(
          yield* Effect.flip(pool("UploadAsset", uploading("drained.txt"))),
          PoolError.NoAvailableBackend
        )
        assert.instanceOf(yield* Effect.flip(pool("CreateAssetFromHash", { hash })), PoolError.NoAvailableBackend)
        const pinned = yield* pool("CreateAssetFromHash", { hash, name: "pinned.txt" }).pipe(
          PoolRouting.withBackend(gpu0)
        )
        assert.strictEqual(pinned.name, "pinned.txt")
      }).pipe(Effect.scoped)
  )

  it.effect("says the Assets API is off when no backend has it", () =>
    Effect.gen(function* () {
      const { comfy, pool } = yield* poolOf({}, {})
      const off = new ComfyError.AssetsDisabled({ feature: "assets" })
      const errors = [
        yield* Effect.flip(pool("ListAssets", {})),
        yield* Effect.flip(comfy("GetAsset", { id: nobody })),
        yield* Effect.flip(comfy("UploadAsset", uploading("cat.txt"))),
        yield* Effect.flip(pool("ListAssetTags", {})),
        yield* Effect.flip(pool("RefineAssetTags", {}))
      ]
      for (const error of errors) {
        assert.deepStrictEqual<unknown>(error, off)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("copies an asset's file to the backend that runs it", () =>
    Effect.gen(function* () {
      const { pool, second } = yield* poolOf(withAssets, withAssets)
      const asset = yield* pool("UploadAsset", { ...uploading("cat.png"), content: FakeComfy.imageBytes })
      const image = ComfySchema.filePath(Option.getOrThrow(ComfySchema.assetFile(asset)))
      const workflow = {
        "1": { class_type: "LoadImage", inputs: { image } },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
      }
      const outputs = yield* ComfySchema.outputsOf(pool("Run", { workflow }).pipe(PoolRouting.withBackend("gpu-1")))
      assert.lengthOf(yield* second.fake.uploads, 1)
      const [out] = ComfySchema.imagesOf(outputs)
      assert.isDefined(out?.id)
      // Pool lookup works both by asset id and by file ref (with or without id).
      assert.strictEqual((yield* pool("GetAsset", { id: out.id })).name, FakeComfy.outputImage.filename)
      assert.isTrue(Bytes.Equivalence(yield* pool("GetImage", out), FakeComfy.imageBytes))
      assert.isTrue(Bytes.Equivalence(yield* pool("GetImage", FakeComfy.outputImage), FakeComfy.imageBytes))
      const jobs = yield* pool("ListJobs", {})
      assert.strictEqual(jobs.jobs[0]?.previewOutput?.id, out.id)
    }).pipe(Effect.scoped)
  )
})

layer(PlatformLayer, { buildPerTest: true })("ComfyPool reactivity", (it) => {
  it.effect("invalidates once for a write, whichever client makes it", () =>
    Effect.gen(function* () {
      const { comfy, pool, reactivity } = yield* poolOf(withAssets, withAssets)
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      const { id } = yield* pool("UploadAsset", uploading("cat.png"))
      assert.deepStrictEqual(yield* woken, { [assets]: 1, [assetTags]: 1, [objectInfo]: 1 })
      const alone = yield* listen(reactivity, [`${assets}:${id}`])
      yield* comfy("UpdateAsset", { id, name: "renamed.png" })
      yield* pool("DeleteAsset", { id })
      assert.deepStrictEqual(yield* woken, { [assets]: 2, [assetTags]: 2 })
      assert.deepStrictEqual(yield* alone.woken, { [`${assets}:${id}`]: 2 })
      yield* pool("FreeMemory", {}).pipe(PoolRouting.withBackend(gpu1))
      assert.deepStrictEqual(yield* woken, { [systemStats]: 1, [vram]: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates every key as a backend's socket connects, and connects again", () =>
    Effect.gen(function* () {
      const { pool, reactivity, second } = yield* poolOf(withAssets, withAssets)
      const passes = yield* Queue.unbounded<string>()
      const unregister = reactivity.registerUnsafe([ReactivityKeys.workflows], () => {
        Queue.offerUnsafe(passes, "refreshed")
      })
      yield* Effect.addFinalizer(() => Effect.sync(unregister))
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      const run = pool("Run", { workflow: { "1": { class_type: "SaveImage", inputs: {} } } }).pipe(
        PoolRouting.withBackend("gpu-1"),
        Stream.runDrain
      )
      yield* run
      yield* Queue.take(passes)
      yield* woken
      // The socket is open, so a run changes only what a run changes.
      yield* run
      assert.deepStrictEqual(yield* woken, { [queue]: 2, [history]: 1, [assets]: 1, [assetTags]: 1 })

      yield* TestClock.adjust("1 second")
      yield* second.fake.dropSockets
      yield* Queue.take(passes)
      assert.deepStrictEqual(
        yield* woken,
        Record.fromEntries(Array.map(allReactivityKeys, (key) => [key, key === connection ? 2 : 1]))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates every key when a health probe sees a backend recover without a WebSocket", () =>
    Effect.gen(function* () {
      const first = yield* fakeBackend(withAssets)
      const second = yield* fakeBackend(withAssets)
      const down = yield* Ref.make(false)
      const toggleable = Layer.effect(
        HttpClient.HttpClient,
        Effect.map(HttpClient.HttpClient, (client) =>
          HttpClient.transform(client, (effect, request) =>
            Effect.flatMap(Ref.get(down), (blocked) =>
              blocked && new URL(request.url).origin === second.baseUrl.origin
                ? Effect.fail(
                    new HttpClientError.HttpClientError({
                      reason: new HttpClientError.TransportError({ request, description: "offline" })
                    })
                  )
                : effect
            )
          )
        )
      )
      const pool = ComfyBackends.layer(
        { "gpu-0": { connection: { baseUrl: first.baseUrl } }, "gpu-1": { connection: { baseUrl: second.baseUrl } } },
        { healthCheckInterval: false, unhealthyThreshold: 1 }
      ).pipe(Layer.provide(toggleable))
      const context = yield* Layer.build(Layer.mergeAll(pool, Reactivity.layer))
      const backends = Context.get(context, ComfyBackends.ComfyBackends)
      const reactivity = Context.get(context, Reactivity.Reactivity)
      const { woken } = yield* listen(reactivity, allReactivityKeys)

      // Initial healthy probe moves Unknown -> Healthy without refreshing.
      assert.isTrue(PoolSchema.BackendHealth.guards.Healthy((yield* backends.probe(gpu1)).health))
      assert.deepStrictEqual(yield* woken, {})

      // Backend fails probe -> Unhealthy (no WebSocket was ever opened).
      yield* Ref.set(down, true)
      assert.isTrue(PoolSchema.BackendHealth.guards.Unhealthy((yield* backends.probe(gpu1)).health))
      assert.deepStrictEqual(yield* woken, {})

      // Backend recovers on probe -> Healthy: every key invalidates once.
      yield* Ref.set(down, false)
      assert.isTrue(PoolSchema.BackendHealth.guards.Healthy((yield* backends.probe(gpu1)).health))
      assert.deepStrictEqual(yield* woken, Record.fromEntries(Array.map(allReactivityKeys, (key) => [key, 1])))
    }).pipe(Effect.scoped)
  )
})

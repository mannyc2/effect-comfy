import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Formatter, Layer, Option, Schema, Stream, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolError,
  PoolHooks,
  PoolRouting,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"
import { internalsOf } from "../../src/pool/internal/backendInternals.ts"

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
      const typedReq = yield* Effect.flip(pool("GetSystemStats"))
      assert.instanceOf(typedReq, PoolError.BackendRequired)
      assert.deepStrictEqual(typedReq.availableBackends, [gpu0, gpu1])

      const comfyReq = yield* Effect.flip(comfy("GetSystemStats"))
      assert.instanceOf(comfyReq, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyReq.status, 400)

      // Unknown backend fails with typed UnknownBackend on PoolClient and HTTP 404 on ComfyClient.
      const typedUnknown = yield* Effect.flip(pool("GetSystemStats").pipe(PoolRouting.withBackend("gpu-99")))
      assert.instanceOf(typedUnknown, PoolError.UnknownBackend)

      const comfyUnknown = yield* Effect.flip(comfy("GetSystemStats").pipe(PoolRouting.withBackend("gpu-99")))
      assert.instanceOf(comfyUnknown, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyUnknown.status, 404)

      // Unmatched tags fail with NoAvailableBackend on PoolClient and HTTP 503 on ComfyClient.
      const typedTags = yield* Effect.flip(pool("QueuePrompt", { workflow }).pipe(PoolRouting.withTags(["h200"])))
      assert.instanceOf(typedTags, PoolError.NoAvailableBackend)

      const comfyTags = yield* Effect.flip(comfy("QueuePrompt", { workflow }).pipe(PoolRouting.withTags(["h200"])))
      assert.instanceOf(comfyTags, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyTags.status, 503)

      // Pinned targeting works for both Effect and streaming calls.
      const stats = yield* comfy("GetSystemStats").pipe(PoolRouting.withBackend("gpu-1"))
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

  it.effect("queues a prompt id once when both clients send it and no PromptDirectory is provided", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const backends = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        },
        { healthCheckInterval: false }
      )
      // The router prefers gpu-1: asked about the second call, it would queue
      // the prompt there too.
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const ctx = yield* Layer.build(
        Layer.mergeAll(ComfyPool.layerClient(), ComfyPool.layerComfyClient()).pipe(
          Layer.provide(
            Layer.mergeAll(
              backends,
              orderedRouter(() => [gpu1, gpu0], seen)
            )
          )
        )
      )
      const pool = Context.get(ctx, ComfyPool.PoolClient)
      const comfy = Context.get(ctx, ComfyClient.ComfyClient)
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000001")

      yield* pool("QueuePrompt", { workflow, promptId }).pipe(PoolRouting.withBackend("gpu-0"))
      const again = yield* comfy("QueuePrompt", { workflow, promptId })
      assert.strictEqual(again.promptId, promptId)
      assert.lengthOf(routed(seen, "QueuePrompt"), 0)
    }).pipe(Effect.scoped)
  )

  it.effect("queues a prompt id once when both clients send it at the same time, even built apart", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const backends = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        },
        { healthCheckInterval: false }
      )
      // `Layer.fresh` shares nothing with the rest of the graph but the pool.
      const ctx = yield* Layer.build(
        Layer.mergeAll(ComfyPool.layerClient(), Layer.fresh(ComfyPool.layerComfyClient())).pipe(Layer.provide(backends))
      )
      const pool = Context.get(ctx, ComfyPool.PoolClient)
      const comfy = Context.get(ctx, ComfyClient.ComfyClient)
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000002")
      // `Waits` keeps the prompt in the queue, where a second POST would show.
      const waiting = {
        "3": { class_type: "Waits", inputs: { seed: 1 } },
        "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
      }

      yield* Effect.all(
        [pool("QueuePrompt", { workflow: waiting, promptId }), comfy("QueuePrompt", { workflow: waiting, promptId })],
        { concurrency: 2, discard: true }
      )
      const queues = yield* Effect.forEach([gpu0, gpu1], (id) => pool("GetQueue").pipe(PoolRouting.withBackend(id)))
      const copies = Array.filter(
        Array.flatMap(queues, (queue) => [...queue.running, ...queue.pending]),
        (entry) => entry.promptId === promptId
      )
      assert.lengthOf(copies, 1)
      yield* Effect.forEach([a, b], ({ fake }) => fake.release, { discard: true })
    }).pipe(Effect.scoped)
  )
})

// Ranks the backends in `order(procedure)`'s order and records every request
// that offers it a choice: asked about one backend, it only vets it.
const orderedRouter = (
  order: (procedure: string) => ReadonlyArray<PoolSchema.BackendId>,
  seen: Array<ComfyRouter.RoutingRequest>,
  usesAffinity = false
) =>
  Layer.succeed(
    ComfyRouter.ComfyRouter,
    ComfyRouter.ComfyRouter.of({
      usesAffinity,
      route: (request, candidates) =>
        Effect.sync(() => {
          if (candidates.length > 1) {
            seen.push(request)
          }
        }).pipe(
          Effect.andThen(ComfyRouter.filterEligible(request, candidates)),
          Effect.map((eligible) => {
            const ids = Array.map(eligible, (snapshot) => snapshot.id)
            const ranked = Array.filter(order(request.procedure), (id) => Array.contains(ids, id))
            return Array.isReadonlyArrayNonEmpty(ranked) ? ranked : ids
          })
        )
    })
  )

// A request to `backend` whose path holds `path` gets `answer` in place of the
// backend's own, as a network between the pool and its backends might do.
interface Override {
  readonly backend: "gpu0" | "gpu1"
  readonly path: string
  readonly answer: (
    request: HttpClientRequest.HttpClientRequest
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>
}

const overriding = (
  client: HttpClient.HttpClient,
  urls: Readonly<Record<Override["backend"], URL>>,
  override: Override
) =>
  HttpClient.transform(client, (own, request) => {
    const url = new URL(request.url)
    return url.origin === urls[override.backend].origin && String.includes(url.pathname, override.path)
      ? override.answer(request)
      : own
  })

const twoBackendPool = (
  router: Layer.Layer<ComfyRouter.ComfyRouter>,
  options?: ComfyPool.Options,
  hooks: Layer.Layer<never> | Layer.Layer<PoolHooks.PoolHooks> = Layer.empty,
  override?: Override
) =>
  Effect.gen(function* () {
    const a = yield* makeFakeBackend
    const b = yield* makeFakeBackend
    const urls = { gpu0: a.connection.baseUrl, gpu1: b.connection.baseUrl }
    const backends = ComfyBackends.layer(
      {
        "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
      },
      { healthCheckInterval: false }
    ).pipe(
      Layer.provide(
        Layer.effect(
          HttpClient.HttpClient,
          Effect.map(HttpClient.HttpClient, (client) =>
            override === undefined ? client : overriding(client, urls, override)
          )
        )
      )
    )
    const ctx = yield* Layer.build(
      ComfyPool.layerClient(options).pipe(
        Layer.provideMerge(Layer.mergeAll(backends, PromptDirectory.layerMemory(), router, hooks))
      )
    )
    return {
      pool: Context.get(ctx, ComfyPool.PoolClient),
      directory: Context.get(ctx, PromptDirectory.PromptDirectory),
      backends: Context.get(ctx, ComfyBackends.ComfyBackends),
      gpu0Url: a.connection.baseUrl,
      gpu1Url: b.connection.baseUrl,
      fakes: [a.fake, b.fake]
    }
  })

const oneBackendPool = (directory: Layer.Layer<PromptDirectory.PromptDirectory>) =>
  Effect.gen(function* () {
    const a = yield* makeFakeBackend
    const backends = ComfyBackends.layer(
      { "gpu-0": { connection: { baseUrl: a.connection.baseUrl } } },
      { healthCheckInterval: false }
    )
    const ctx = yield* Layer.build(
      ComfyPool.layerClient().pipe(Layer.provideMerge(Layer.mergeAll(backends, directory)))
    )
    return { pool: Context.get(ctx, ComfyPool.PoolClient), gpu0Url: a.connection.baseUrl }
  })

// A PromptDirectory written as a class, whose methods live on its prototype.
class ClassDirectory {
  readonly #inner: PromptDirectory.PromptDirectory["Service"]
  constructor(inner: PromptDirectory.PromptDirectory["Service"]) {
    this.#inner = inner
  }
  getOrReserve<E, R>(promptId: ComfySchema.PromptId, choose: Effect.Effect<PoolSchema.BackendId, E, R>) {
    return this.#inner.getOrReserve(promptId, choose)
  }
  get(promptId: ComfySchema.PromptId) {
    return this.#inner.get(promptId)
  }
  set(promptId: ComfySchema.PromptId, owner: PromptDirectory.PromptOwnerInput) {
    return this.#inner.set(promptId, owner)
  }
  release(promptId: ComfySchema.PromptId, backendId: PoolSchema.BackendId) {
    return this.#inner.release(promptId, backendId)
  }
  evict(promptId: ComfySchema.PromptId, backendId: PoolSchema.BackendId) {
    return this.#inner.evict(promptId, backendId)
  }
  recordArtifact(ref: ComfySchema.ImageRef, backendId: PoolSchema.BackendId) {
    return this.#inner.recordArtifact(ref, backendId)
  }
  recordCopy(ref: ComfySchema.ImageRef, version: number, to: PoolSchema.BackendId) {
    return this.#inner.recordCopy(ref, version, to)
  }
  getArtifact(ref: ComfySchema.ImageRef) {
    return this.#inner.getArtifact(ref)
  }
  locateArtifact(ref: ComfySchema.ImageRef) {
    return this.#inner.locateArtifact(ref)
  }
}

const isRequestError = Schema.is(ComfyError.ComfyRequestError)

// What a mask upload gave: "stored", or how it failed.
const maskOutcome = <E>(upload: Effect.Effect<unknown, E>) =>
  Effect.match(upload, {
    onSuccess: () => "stored",
    onFailure: (error) => (isRequestError(error) ? `status ${error.status}` : Formatter.format(error))
  })

const ownerOf = (directory: PromptDirectory.PromptDirectory["Service"], events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Effect.gen(function* () {
    const queued = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Queued(event))
    assert.isTrue(Option.isSome(queued))
    if (Option.isNone(queued)) {
      return Option.none<PoolSchema.BackendId>()
    }
    return Option.map(yield* directory.get(queued.value.promptId), (entry) => entry.backendId)
  })

const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

// Loads `image` and saves it, as an img2img run starts.
const loading = (image: string) => ({
  ...Samples.upscale,
  "1": { class_type: "LoadImage", inputs: { image }, _meta: { title: "Photo" } }
})

const routed = (seen: ReadonlyArray<ComfyRouter.RoutingRequest>, procedure: string) =>
  Array.filter(seen, (request) => request.procedure === procedure)

// Uploads prefer gpu-0, everything else gpu-1, so a run goes where its
// uploads are not.
const uploadsFirstOnGpu0 = (procedure: string) => (procedure === "UploadImage" ? [gpu0, gpu1] : [gpu1, gpu0])

// What `client` (a backend's own) gives for `ref`: its bytes, or the status it
// fails with.
const fileOn = (client: ComfyClient.ComfyClient["Service"], ref: ComfySchema.ImageRef) =>
  Effect.match(client("GetImage", ref), {
    onSuccess: (bytes) => Array.fromIterable(bytes),
    onFailure: (error) => (isRequestError(error) ? `status ${error.status}` : Formatter.format(error))
  })

layer(PlatformLayer, { buildPerTest: true })("ComfyPool interrupting", (it) => {
  const interruptedPool = Effect.gen(function* () {
    const { fakes, pool } = yield* twoBackendPool(orderedRouter(() => [gpu0, gpu1], []))
    return {
      pool,
      // What each backend was asked to interrupt, gpu-0 first.
      interrupts: Effect.forEach(fakes, (fake) => fake.posted("/interrupt"))
    }
  })

  it.effect("interrupts a prompt on the backend that has it, and asks no other", () =>
    Effect.gen(function* () {
      const { interrupts, pool } = yield* interruptedPool
      const { promptId } = yield* pool("QueuePrompt", { workflow }).pipe(PoolRouting.withBackend("gpu-1"))
      yield* pool("Interrupt", { promptId })
      assert.deepStrictEqual(yield* interrupts, [[], [{ prompt_id: promptId }]])
    })
  )

  it.effect("interrupts whatever runs only on the backend the caller names", () =>
    Effect.gen(function* () {
      const { interrupts, pool } = yield* interruptedPool
      const error = yield* Effect.flip(pool("Interrupt", { any: true }))
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(yield* interrupts, [[], []])
      yield* pool("Interrupt", { any: true }).pipe(PoolRouting.withBackend("gpu-1"))
      assert.deepStrictEqual(yield* interrupts, [[], [{}]])
    })
  )
})

layer(PlatformLayer, { buildPerTest: true })("ComfyPool routing by what a run needs", (it) => {
  it.effect("runs a write where the router puts it, copying there the files it loads", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const { directory, gpu1Url, pool } = yield* twoBackendPool(
        orderedRouter((procedure) => uploadsFirstOnGpu0(procedure), seen)
      )
      const gpu1Own = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl: gpu1Url })), ComfyClient.ComfyClient)
      const uploaded = yield* pool("UploadImage", { image: photo, filename: "photo.png" })
      const image = uploaded.filename
      // ComfyUI echoes the subfolder as sent, slash and all, where the run
      // names the file `pets/photo.png`.
      const nested = yield* pool("UploadImage", { image: photo, filename: "photo.png", subfolder: "pets/" })
      assert.strictEqual(nested.subfolder, "pets/")
      const nestedRef = { ...nested, subfolder: "pets" }

      const events = yield* Stream.runCollect(pool("Run", { workflow: loading(`pets/${nested.filename}`) }))
      assert.deepStrictEqual(yield* ownerOf(directory, events), Option.some(gpu1))
      assert.deepStrictEqual(yield* fileOn(gpu1Own, nestedRef), Array.fromIterable(photo))
      assert.deepStrictEqual(yield* directory.locateArtifact(nestedRef), [gpu0, gpu1])
      assert.strictEqual(yield* fileOn(gpu1Own, uploaded), "status 404", "only what a run loads is copied")

      const queued = yield* pool("QueuePrompt", { workflow: loading(image) })
      const owner = yield* directory.get(queued.promptId)
      assert.isTrue(Option.exists(owner, (entry) => entry.backendId === gpu1))
      assert.deepStrictEqual(yield* fileOn(gpu1Own, uploaded), Array.fromIterable(photo))

      const template = (photoName: string) =>
        pool("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.upscale }),
          params: { "Photo.image": photoName }
        })
      assert.deepStrictEqual(yield* ownerOf(directory, yield* Stream.runCollect(template(image))), Option.some(gpu1))
      // gpu-1 checked the first template against its own file choices; it
      // finds a file copied since among them.
      const fresh = yield* pool("UploadImage", { image: photo, filename: "fresh.png" })
      const templated = yield* Stream.runCollect(template(fresh.filename))
      assert.deepStrictEqual(yield* ownerOf(directory, templated), Option.some(gpu1))
      assert.deepStrictEqual(yield* fileOn(gpu1Own, fresh), Array.fromIterable(photo))

      assert.deepStrictEqual(
        Array.map(seen, (request) => request.procedure),
        ["UploadImage", "UploadImage", "Run", "QueuePrompt", "RunTemplate", "UploadImage", "RunTemplate"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("copies nothing when storage is shared", () =>
    Effect.gen(function* () {
      const { directory, gpu1Url, pool } = yield* twoBackendPool(
        orderedRouter((procedure) => uploadsFirstOnGpu0(procedure), []),
        { storage: "shared" }
      )
      const gpu1Own = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl: gpu1Url })), ComfyClient.ComfyClient)
      const uploaded = yield* pool("UploadImage", { image: photo, filename: "photo.png" })
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000031")
      // Two fakes share no disk, so a file shared storage would hold is not on
      // gpu-1, and gpu-1, where the write goes, refuses it for that file.
      const refused = yield* Effect.flip(pool("QueuePrompt", { workflow: loading(uploaded.filename), promptId }))
      assert.instanceOf(refused, ComfyError.PromptValidationError)
      assert.deepStrictEqual(
        Array.map(ComfyError.missingInputFiles(refused), (missing) => missing.file),
        [uploaded.filename]
      )
      assert.strictEqual(yield* fileOn(gpu1Own, uploaded), "status 404")
      assert.isTrue(Option.isNone(yield* directory.get(promptId)))
    }).pipe(Effect.scoped)
  )

  it.effect("runs a write on a backend with the tags asked for, copying its uploads there", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const ctx = yield* Layer.build(
        ComfyPool.layerClient().pipe(
          Layer.provideMerge(
            ComfyBackends.layer(
              {
                "gpu-0": { connection: { baseUrl: a.connection.baseUrl }, tags: ["small"] },
                "gpu-1": { connection: { baseUrl: b.connection.baseUrl }, tags: ["big"] }
              },
              { healthCheckInterval: false }
            )
          )
        )
      )
      const pool = Context.get(ctx, ComfyPool.PoolClient)
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const uploaded = yield* pool("UploadImage", { image: photo, filename: "photo.png" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )

      const queued = yield* pool("QueuePrompt", { workflow: loading(uploaded.filename) }).pipe(
        PoolRouting.withTags(["big"])
      )
      assert.isTrue(
        Option.exists(yield* internalsOf(backends).directory.get(queued.promptId), (entry) => entry.backendId === gpu1)
      )
      const gpu1Own = Context.get(
        yield* Layer.build(ComfyClient.layer({ baseUrl: b.connection.baseUrl })),
        ComfyClient.ComfyClient
      )
      assert.deepStrictEqual(yield* fileOn(gpu1Own, uploaded), Array.fromIterable(photo))
    }).pipe(Effect.scoped)
  )

  // ComfyUI opens the original and the mask with Pillow, so both must be real images of the same size.
  it.effect("uploads a mask where its original is, asking the backends when the pool has no record", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const { directory, gpu1Url, pool } = yield* twoBackendPool(orderedRouter(() => [gpu0, gpu1], seen))
      // Uploaded to gpu-1 past the pool, so the pool has no record of it.
      const direct = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl: gpu1Url })), ComfyClient.ComfyClient)
      const original = yield* direct("UploadImage", { image: FakeComfy.imageBytes, filename: "photo.png" })

      const mask = yield* pool("UploadMask", {
        image: FakeComfy.imageBytes,
        filename: "mask.png",
        originalRef: original
      })
      assert.deepStrictEqual(yield* directory.locateArtifact(mask), [gpu1])
      assert.lengthOf(routed(seen, "UploadMask"), 0)

      // ComfyUI would store nothing and answer 200 on a backend without the
      // original; the pool answers as `/view` does.
      const missing = yield* Effect.flip(
        pool("UploadMask", {
          image: FakeComfy.imageBytes,
          filename: "mask.png",
          originalRef: { ...original, filename: "gone.png" }
        })
      )
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.strictEqual(missing.status, 404)
    }).pipe(Effect.scoped)
  )

  it.effect("sends a prompt id back to its backend after that backend stops taking work", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const { backends, directory, pool } = yield* twoBackendPool(
        orderedRouter((procedure) => uploadsFirstOnGpu0(procedure), seen)
      )
      const uploaded = yield* pool("UploadImage", { image: photo, filename: "photo.png" })
      const run = {
        workflow: loading(uploaded.filename),
        promptId: ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000011")
      }
      assert.deepStrictEqual(yield* ownerOf(directory, yield* Stream.runCollect(pool("Run", run))), Option.some(gpu1))

      // A draining gpu-1 takes no new prompt, but this one is already its own.
      yield* backends.drain(gpu1)
      // The run follows the prompt where it is.
      const again = yield* Stream.runCollect(pool("Run", run))
      assert.isTrue(Array.some(again, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.isTrue(Option.exists(yield* directory.get(run.promptId), (owner) => owner.backendId === gpu1))
      assert.lengthOf(routed(seen, "Run"), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("asks the router where a re-sent prompt goes when its first backend left", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const { directory, pool } = yield* twoBackendPool(
        orderedRouter((procedure) => uploadsFirstOnGpu0(procedure), seen)
      )
      const uploaded = yield* pool("UploadImage", { image: photo, filename: "photo.png" })
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000013")
      // The directory remembers a backend this pool no longer has.
      yield* directory.set(promptId, { backendId: PoolSchema.BackendId.make("gpu-9"), uncertain: false })

      const refused = yield* Effect.flip(
        pool("QueuePrompt", { workflow: loading(uploaded.filename), promptId }).pipe(PoolRouting.withTags(["sdxl"]))
      )
      assert.instanceOf(refused, PoolError.NoAvailableBackend)
    }).pipe(Effect.scoped)
  )

  // ComfyUI opens the original and the mask with Pillow, so both must be real images of the same size.
  it.effect("stops asking the backends for a mask's original once one has it", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      // gpu-1 never answers `/view`: the upload waits on it only if the pool
      // asks every backend before choosing.
      const { directory, gpu0Url, pool } = yield* twoBackendPool(
        orderedRouter(() => [gpu0, gpu1], seen),
        undefined,
        Layer.empty,
        { backend: "gpu1", path: "/view", answer: () => Effect.never }
      )
      const direct = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl: gpu0Url })), ComfyClient.ComfyClient)
      const original = yield* direct("UploadImage", { image: FakeComfy.imageBytes, filename: "photo.png" })

      const mask = yield* pool("UploadMask", {
        image: FakeComfy.imageBytes,
        filename: "mask.png",
        originalRef: original
      })
      assert.deepStrictEqual(yield* directory.locateArtifact(mask), [gpu0])
    }).pipe(Effect.scoped)
  )

  it.effect("uploads a mask in a pool of one as its backend answers it, asking nothing first", () =>
    Effect.gen(function* () {
      const { gpu0Url, pool } = yield* oneBackendPool(PromptDirectory.layerMemory())
      const direct = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl: gpu0Url })), ComfyClient.ComfyClient)
      const upload = {
        image: photo,
        filename: "mask.png",
        originalRef: { filename: "gone.png", subfolder: "", type: "input" as const }
      }
      // Whatever ComfyUI does with a mask whose original it lacks, the pool
      // gives the same, not the 404 a search of the backends would.
      assert.strictEqual(
        yield* maskOutcome(pool("UploadMask", upload)),
        yield* maskOutcome(direct("UploadMask", upload))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a template's description out of PoolHooks, failover included", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const failovers: Array<string> = []
      const { pool } = yield* twoBackendPool(
        orderedRouter((procedure) => (procedure === "DescribeTemplate" ? [gpu0, gpu1] : [gpu1, gpu0]), seen, true),
        undefined,
        Layer.succeed(
          PoolHooks.PoolHooks,
          PoolHooks.PoolHooks.of({
            onFailover: ({ from, to }) =>
              Effect.sync(() => {
                failovers.push(`${from} -> ${to}`)
              })
          })
        ),
        // gpu-0 cannot describe the template, so the description moves on to gpu-1.
        {
          backend: "gpu0",
          path: "/object_info",
          answer: (request) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, description: "connection refused" })
              })
            )
        }
      )
      const events = yield* Stream.runCollect(
        pool("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img }),
          params: { "Load Checkpoint.ckpt_name": "sd_xl_base_1.0.safetensors" }
        })
      )
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.lengthOf(routed(seen, "DescribeTemplate"), 1)
      assert.deepStrictEqual(failovers, [])
    }).pipe(Effect.scoped)
  )

  it.effect("keys a template on its model though the first backend asked lacks it", () =>
    Effect.gen(function* () {
      const seen: Array<ComfyRouter.RoutingRequest> = []
      const { pool } = yield* twoBackendPool(
        orderedRouter((procedure) => (procedure === "DescribeTemplate" ? [gpu0, gpu1] : [gpu1, gpu0]), seen, true),
        undefined,
        undefined,
        // gpu-0 has another checkpoint, so it cannot describe the template.
        {
          backend: "gpu0",
          path: "/object_info/CheckpointLoaderSimple",
          answer: (request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  CheckpointLoaderSimple: {
                    input: { required: { ckpt_name: [["other.safetensors"]] } },
                    output: ["MODEL", "CLIP", "VAE"],
                    name: "CheckpointLoaderSimple"
                  }
                })
              )
            )
        }
      )
      yield* Stream.runDrain(
        pool("RunTemplate", { source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img }) })
      )
      assert.deepStrictEqual(
        Array.map(routed(seen, "RunTemplate"), (request) => request.affinityKey),
        ["model:v1-5-pruned-emaonly.safetensors"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("lists a template's problems on a backend that has its node classes, when one has", () =>
    Effect.gen(function* () {
      const { pool } = yield* twoBackendPool(
        orderedRouter(() => [gpu0, gpu1], []),
        undefined,
        undefined,
        // gpu-0 does not have the class.
        {
          backend: "gpu0",
          path: "/object_info/CheckpointLoaderSimple",
          answer: (request) => Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({})))
        }
      )
      const problemsOf = (changed: typeof Samples.txt2img) =>
        Effect.map(
          pool("DescribeTemplate", {
            source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: { ...Samples.txt2img, ...changed } }),
            withProblems: true
          }),
          ({ problems }) => problems && Array.map(problems, (problem) => problem._tag)
        )
      const noModel = {
        "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "harbor-xl.safetensors" } }
      }
      assert.isUndefined(yield* problemsOf({}))
      assert.deepStrictEqual(yield* problemsOf(noModel), ["UnknownChoice"])
      // No backend has this one.
      const noClass = { "50": { class_type: "UpscaleModelLoader", inputs: {} } }
      assert.include(yield* problemsOf(noClass), "UnknownNodeClass")
    }).pipe(Effect.scoped)
  )

  it.effect("works with a PromptDirectory written as a class", () =>
    Effect.gen(function* () {
      const inner = Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory)
      const { pool } = yield* oneBackendPool(
        Layer.succeed(PromptDirectory.PromptDirectory, PromptDirectory.PromptDirectory.of(new ClassDirectory(inner)))
      )
      const uploaded = yield* pool("UploadImage", { image: photo, filename: "photo.png", subfolder: "pets/" })
      assert.deepStrictEqual(yield* inner.locateArtifact({ ...uploaded, subfolder: "pets" }), [gpu0])
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000012")
      yield* pool("QueuePrompt", { workflow, promptId })
      assert.isTrue(Option.exists(yield* inner.get(promptId), (owner) => owner.backendId === gpu0))
    }).pipe(Effect.scoped)
  )

  it.effect("routes a template by the models it loads when the router ranks by affinity", () =>
    Effect.gen(function* () {
      const sdxl = "sd_xl_base_1.0.safetensors"
      const run = {
        source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img }),
        params: { "Load Checkpoint.ckpt_name": sdxl }
      }

      const seen: Array<ComfyRouter.RoutingRequest> = []
      const decided: Array<string> = []
      const { pool } = yield* twoBackendPool(
        orderedRouter(() => [gpu0, gpu1], seen, true),
        undefined,
        Layer.succeed(
          PoolHooks.PoolHooks,
          PoolHooks.PoolHooks.of({
            onRouteDecision: ({ procedure }) =>
              Effect.sync(() => {
                decided.push(procedure)
              })
          })
        )
      )
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000003")
      const events = yield* Stream.runCollect(pool("RunTemplate", { ...run, promptId }))
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.lengthOf(routed(seen, "DescribeTemplate"), 1)
      assert.deepStrictEqual(
        Array.map(routed(seen, "RunTemplate"), (request) => request.affinityKey),
        [`model:${sdxl}`]
      )
      // The description is the pool's own call, not the caller's.
      assert.deepStrictEqual(decided, ["RunTemplate"])

      // A prompt id the pool already placed is not described again.
      yield* Stream.runDrain(pool("RunTemplate", { ...run, promptId }))
      assert.lengthOf(routed(seen, "DescribeTemplate"), 1)

      // A caller's own key wins, and saves the description.
      seen.length = 0
      yield* Stream.runDrain(pool("RunTemplate", run).pipe(PoolRouting.withAffinity("mine")))
      assert.lengthOf(routed(seen, "DescribeTemplate"), 0)
      assert.deepStrictEqual(
        Array.map(routed(seen, "RunTemplate"), (request) => request.affinityKey),
        ["mine"]
      )

      // A router that ignores the key costs no description.
      const plainSeen: Array<ComfyRouter.RoutingRequest> = []
      const plain = yield* twoBackendPool(orderedRouter(() => [gpu0, gpu1], plainSeen))
      yield* Stream.runDrain(plain.pool("RunTemplate", run))
      assert.lengthOf(routed(plainSeen, "DescribeTemplate"), 0)
      assert.deepStrictEqual(
        Array.map(routed(plainSeen, "RunTemplate"), (request) => request.affinityKey),
        [undefined]
      )
    }).pipe(Effect.scoped)
  )
})

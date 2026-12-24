import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Effect,
  Fiber,
  Formatter,
  Latch,
  Layer,
  Option,
  Predicate,
  Record,
  Ref,
  Schema,
  Stream
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, type HttpClientRequest } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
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

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")
const gpu2 = PoolSchema.BackendId.make("gpu-2")

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => Context.get(context, ComfyConnection.ComfyConnection).baseUrl)
)

/** A request the pool sent one of its backends. */
interface Sent {
  readonly backend: PoolSchema.BackendId
  readonly method: string
  readonly path: string
}

const isUpload = (sent: Sent) => sent.method === "POST" && sent.path === "/upload/image"
const isQueue = (sent: Sent) => sent.method === "POST" && sent.path === "/prompt"
const isDownload = (sent: Sent) => sent.method === "GET" && sent.path === "/view"

const requestKinds = {
  upload: (sent: Sent) => isUpload(sent),
  queue: (sent: Sent) => isQueue(sent),
  download: (sent: Sent) => isDownload(sent)
}

const refused = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, description: "connection refused" })
    })
  )

interface PoolSetup {
  /** How many backends, `gpu-0` first. */
  readonly size: 2 | 3
  /** How the router ranks backends for a write; it ranks them in order for an upload. */
  readonly writes: ReadonlyArray<PoolSchema.BackendId>
  /** Requests the network between the pool and its backends refuses. */
  readonly refuses?: ((sent: Sent) => boolean) | undefined
  /** Runs before each request goes out. */
  readonly before?: ((sent: Sent) => Effect.Effect<void>) | undefined
  readonly hooks?: Layer.Layer<PoolHooks.PoolHooks> | undefined
  readonly breaker?: Layer.Layer<CircuitBreaker.CircuitBreaker> | undefined
}

// A pool of fake backends whose requests from the pool are logged, in the
// order they go out, and each backend's own client, past the pool.
const poolOf = (setup: PoolSetup) =>
  Effect.gen(function* () {
    const ids = Array.take([gpu0, gpu1, gpu2], setup.size)
    const urls = yield* Effect.forEach(ids, (id) => Effect.map(makeFakeBackend, (url) => [id, url] as const))
    const sent: Array<Sent> = []
    const logging = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.transform(client, (own, request) => {
          const url = new URL(request.url)
          const backend = Array.findFirst(urls, ([, base]) => base.origin === url.origin)
          if (Option.isNone(backend)) {
            return own
          }
          const entry = { backend: backend.value[0], method: request.method, path: url.pathname }
          return Effect.andThen(
            Effect.andThen(
              Effect.sync(() => {
                sent.push(entry)
              }),
              setup.before?.(entry) ?? Effect.void
            ),
            setup.refuses?.(entry) === true ? refused(request) : own
          )
        })
      )
    )
    const router = Layer.succeed(
      ComfyRouter.ComfyRouter,
      ComfyRouter.ComfyRouter.of({
        route: (request, candidates) =>
          Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) => {
            const offered = Array.map(eligible, (snapshot) => snapshot.id)
            const order = request.procedure === "UploadImage" ? ids : setup.writes
            const ranked = Array.filter(order, (id) => Array.contains(offered, id))
            return Array.isReadonlyArrayNonEmpty(ranked) ? ranked : offered
          })
      })
    )
    const backends = ComfyBackends.layer(
      Record.fromEntries(Array.map(urls, ([id, url]) => [id, { connection: { baseUrl: url } }])),
      { healthCheckInterval: false }
    ).pipe(Layer.provide(logging), Layer.provide(setup.breaker ?? Layer.empty))
    const ctx = yield* Layer.build(
      Layer.mergeAll(ComfyPool.layerClient(), ComfyPool.layerComfyClient()).pipe(
        Layer.provideMerge(Layer.mergeAll(backends, PromptDirectory.layerMemory(), router, setup.hooks ?? Layer.empty))
      )
    )
    const own = yield* Effect.forEach(urls, ([id, url]) =>
      Effect.map(
        Layer.build(ComfyClient.layer({ baseUrl: url })),
        (context) => [id, Context.get(context, ComfyClient.ComfyClient)] as const
      )
    )
    const ownClient = (backend: PoolSchema.BackendId) =>
      Effect.map(Effect.fromOption(Array.findFirst(own, ([id]) => id === backend)), ([, client]) => client)
    return {
      pool: Context.get(ctx, ComfyPool.PoolClient),
      comfy: Context.get(ctx, ComfyClient.ComfyClient),
      directory: Context.get(ctx, PromptDirectory.PromptDirectory),
      backends: Context.get(ctx, ComfyBackends.ComfyBackends),
      sent,
      sentTo: (backend: PoolSchema.BackendId, kind: keyof typeof requestKinds) =>
        Array.filter(sent, (entry) => entry.backend === backend && requestKinds[kind](entry)).length,
      // Writes `ref` on a backend past the pool, which records nothing of it.
      put: (backend: PoolSchema.BackendId, ref: ComfySchema.ImageRef) =>
        Effect.flatMap(ownClient(backend), (client) =>
          client("UploadImage", { image: first, filename: ref.filename, subfolder: ref.subfolder, type: ref.type })
        ),
      // What a backend's own `/view` gives for `ref`: its bytes, or the status it fails with.
      fileOn: (backend: PoolSchema.BackendId, ref: ComfySchema.ImageRef) =>
        Effect.match(
          Effect.flatMap(ownClient(backend), (client) => client("GetImage", ref)),
          {
            onSuccess: (bytes) => Array.fromIterable(bytes),
            onFailure: (error) => (isRequestError(error) ? `status ${error.status}` : Formatter.format(error))
          }
        )
    }
  })

const isRequestError = Schema.is(ComfyError.ComfyRequestError)

const first = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 1, 1])
const second = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2, 2, 2])

// Loads `image` and saves it, as an img2img run starts.
const loading = (image: string) => ({
  ...Samples.upscale,
  "1": { class_type: "LoadImage", inputs: { image }, _meta: { title: "Photo" } }
})

// Loads two images, as an edit that combines them does.
const loadingBoth = (a: string, b: string) => ({
  ...loading(a),
  "5": { class_type: "LoadImage", inputs: { image: b } },
  "6": { class_type: "SaveImage", inputs: { images: ["5", 0], filename_prefix: "second" } }
})

const tripsAtOnce = () =>
  ComfyBackends.layerCircuitBreaker({ tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" })

const output = (filename: string): ComfySchema.ImageRef => ({ filename, subfolder: "", type: "output" })

layer(PlatformLayer, { buildPerTest: true })("ComfyPool copying uploads between local disks", (it) => {
  it.effect("runs a two-image edit whose images are on different backends, copying both where it runs", () =>
    Effect.gen(function* () {
      const { directory, fileOn, pool, sent, sentTo } = yield* poolOf({ size: 3, writes: [gpu2] })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const b = yield* pool("UploadImage", { image: second, filename: "b.png", subfolder: "edits" }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      const bRef = { ...b, subfolder: "edits" }
      sent.length = 0

      const events = yield* Stream.runCollect(pool("Run", { workflow: loadingBoth(a.filename, `edits/${b.filename}`) }))
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.deepStrictEqual(yield* fileOn(gpu2, a), Array.fromIterable(first))
      assert.deepStrictEqual(yield* fileOn(gpu2, bRef), Array.fromIterable(second))
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu0, gpu2])
      assert.deepStrictEqual(yield* directory.locateArtifact(bRef), [gpu1, gpu2])

      // Each file is read from its own backend, and both are on gpu-2 before
      // the prompt is.
      assert.strictEqual(sentTo(gpu0, "download"), 1)
      assert.strictEqual(sentTo(gpu1, "download"), 1)
      const onGpu2 = Array.filter(sent, (entry) => entry.backend === gpu2 && (isUpload(entry) || isQueue(entry)))
      assert.deepStrictEqual(
        Array.map(onGpu2, (entry) => entry.path),
        ["/upload/image", "/upload/image", "/prompt"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("copies a file once for concurrent writes that need it on one backend, and not again", () =>
    Effect.gen(function* () {
      const { directory, fileOn, pool, sentTo } = yield* poolOf({ size: 2, writes: [gpu1] })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))

      const queued = yield* Effect.forEach(
        Array.range(1, 4),
        () => pool("QueuePrompt", { workflow: loading(a.filename) }),
        { concurrency: 4 }
      )
      yield* pool("QueuePrompt", { workflow: loading(a.filename) })
      for (const { promptId } of queued) {
        assert.isTrue(Option.exists(yield* directory.get(promptId), (owner) => owner.backendId === gpu1))
      }
      assert.strictEqual(sentTo(gpu1, "upload"), 1)
      assert.strictEqual(sentTo(gpu0, "download"), 1)
      assert.strictEqual(sentTo(gpu1, "queue"), 5)
      assert.deepStrictEqual(yield* fileOn(gpu1, a), Array.fromIterable(first))
    }).pipe(Effect.scoped)
  )

  it.effect("copies nothing again for a prompt id sent twice", () =>
    Effect.gen(function* () {
      const { pool, sentTo } = yield* poolOf({ size: 2, writes: [gpu1] })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const run = {
        workflow: loading(a.filename),
        promptId: ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000021")
      }
      yield* Stream.runDrain(pool("Run", run))
      yield* Stream.runDrain(pool("Run", run))
      assert.strictEqual(sentTo(gpu1, "upload"), 1)
      assert.strictEqual(sentTo(gpu0, "download"), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("moves a write to the next backend when copying to the first fails, and copies there", () =>
    Effect.gen(function* () {
      const failovers: Array<string> = []
      const { directory, fileOn, pool, sentTo } = yield* poolOf({
        size: 3,
        writes: [gpu1, gpu2, gpu0],
        refuses: (sent) => sent.backend === gpu1 && isUpload(sent),
        hooks: Layer.succeed(
          PoolHooks.PoolHooks,
          PoolHooks.PoolHooks.of({
            onFailover: ({ from, procedure, promptId, reason, to }) =>
              Effect.sync(() => {
                failovers.push(`${procedure} ${promptId ?? "without an id"}, ${from} -> ${to}: ${reason}`)
              })
          })
        )
      })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const b = yield* pool("UploadImage", { image: second, filename: "b.png" }).pipe(PoolRouting.withBackend("gpu-0"))

      const promptId = yield* ComfySchema.randomPromptId
      const queued = yield* pool("QueuePrompt", { workflow: loading(a.filename) })
      assert.isTrue(Option.exists(yield* directory.get(queued.promptId), (owner) => owner.backendId === gpu2))
      const events = yield* Stream.runCollect(pool("Run", { workflow: loading(b.filename), promptId }))
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))

      assert.deepStrictEqual(yield* fileOn(gpu2, a), Array.fromIterable(first))
      assert.deepStrictEqual(yield* fileOn(gpu2, b), Array.fromIterable(second))
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu0, gpu2])
      assert.deepStrictEqual(yield* directory.locateArtifact(b), [gpu0, gpu2])
      assert.strictEqual(sentTo(gpu1, "queue"), 0)
      assert.deepStrictEqual(failovers, [
        "QueuePrompt without an id, gpu-1 -> gpu-2: UploadNotCopied(upload)",
        `Run ${promptId}, gpu-1 -> gpu-2: UploadNotCopied(upload)`
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("runs a write on a backend holding its file when the file cannot be read for a copy", () =>
    Effect.gen(function* () {
      const { directory, pool, sentTo } = yield* poolOf({
        size: 2,
        writes: [gpu1, gpu0],
        refuses: (sent) => sent.backend === gpu0 && isDownload(sent)
      })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const queued = yield* pool("QueuePrompt", { workflow: loading(a.filename) })
      assert.isTrue(Option.exists(yield* directory.get(queued.promptId), (owner) => owner.backendId === gpu0))
      assert.strictEqual(sentTo(gpu1, "upload"), 0)
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu0])
    }).pipe(Effect.scoped)
  )

  it.effect("fails with UploadNotCopied, saying which step failed, when no backend left can take the file", () =>
    Effect.gen(function* () {
      const unreadable = yield* poolOf({
        size: 2,
        writes: [gpu1, gpu0],
        refuses: (sent) => sent.backend === gpu0 && isDownload(sent)
      })
      const a = yield* unreadable
        .pool("UploadImage", { image: first, filename: "a.png" })
        .pipe(PoolRouting.withBackend("gpu-0"))
      const promptId = ComfySchema.PromptId.make("4f9a2c1e-0000-4000-8000-000000000022")
      const failed = yield* Effect.flip(
        unreadable
          .pool("QueuePrompt", { workflow: loading(a.filename), promptId })
          .pipe(PoolRouting.withBackend("gpu-1"))
      )
      assert.instanceOf(failed, PoolError.UploadNotCopied)
      assert.deepStrictEqual([failed.from, failed.to, failed.step], [gpu0, gpu1, "download"])
      assert.deepStrictEqual(failed.file, a)
      assert.strictEqual(
        failed.message,
        `Could not copy input/${a.filename} from backend "gpu-0" to "gpu-1": reading it from "gpu-0" failed: ${failed.cause.message}`
      )
      // Nothing was queued, so the prompt id is free for the next try.
      assert.strictEqual(unreadable.sentTo(gpu1, "queue"), 0)
      assert.isTrue(Option.isNone(yield* unreadable.directory.get(promptId)))

      // Past the location-transparent client, a copy that failed is a 502.
      const viaComfy = yield* Effect.flip(
        unreadable.comfy("QueuePrompt", { workflow: loading(a.filename) }).pipe(PoolRouting.withBackend("gpu-1"))
      )
      assert.instanceOf(viaComfy, ComfyError.ComfyRequestError)
      assert.strictEqual(viaComfy.status, 502)

      const unwritable = yield* poolOf({
        size: 2,
        writes: [gpu1],
        refuses: (sent) => sent.backend === gpu1 && isUpload(sent)
      })
      const b = yield* unwritable
        .pool("UploadImage", { image: first, filename: "b.png" })
        .pipe(PoolRouting.withBackend("gpu-0"))
      const notWritten = yield* Effect.flip(
        Stream.runDrain(
          unwritable.pool("Run", { workflow: loading(b.filename), promptId }).pipe(PoolRouting.withBackend("gpu-1"))
        )
      )
      assert.instanceOf(notWritten, PoolError.UploadNotCopied)
      assert.deepStrictEqual([notWritten.from, notWritten.to, notWritten.step], [gpu0, gpu1, "upload"])
    }).pipe(Effect.scoped)
  )

  it.effect(
    "counts a copy that failed writing against its target, and one that failed reading against its source",
    () =>
      Effect.gen(function* () {
        const circuits = (backends: ComfyBackends.ComfyBackends["Service"]) =>
          Effect.forEach([gpu0, gpu1], (id) => Effect.map(backends.snapshot(id), (snapshot) => snapshot.circuit))

        const unwritable = yield* poolOf({
          size: 2,
          writes: [gpu1],
          refuses: (sent) => sent.backend === gpu1 && isUpload(sent),
          breaker: tripsAtOnce()
        })
        const a = yield* unwritable
          .pool("UploadImage", { image: first, filename: "a.png" })
          .pipe(PoolRouting.withBackend("gpu-0"))
        const notWritten = yield* Effect.flip(
          unwritable.pool("QueuePrompt", { workflow: loading(a.filename) }).pipe(PoolRouting.withBackend("gpu-1"))
        )
        assert.instanceOf(notWritten, PoolError.UploadNotCopied)
        assert.deepStrictEqual(yield* circuits(unwritable.backends), ["Closed", "Open"])

        const unreadable = yield* poolOf({
          size: 2,
          writes: [gpu1],
          refuses: (sent) => sent.backend === gpu0 && isDownload(sent),
          breaker: tripsAtOnce()
        })
        const b = yield* unreadable
          .pool("UploadImage", { image: first, filename: "b.png" })
          .pipe(PoolRouting.withBackend("gpu-0"))
        const notRead = yield* Effect.flip(
          unreadable.pool("QueuePrompt", { workflow: loading(b.filename) }).pipe(PoolRouting.withBackend("gpu-1"))
        )
        assert.instanceOf(notRead, PoolError.UploadNotCopied)
        assert.deepStrictEqual(yield* circuits(unreadable.backends), ["Open", "Closed"])
      }).pipe(Effect.scoped)
  )

  it.effect("copies the files of a write pinned to a backend there", () =>
    Effect.gen(function* () {
      const { directory, fileOn, pool } = yield* poolOf({ size: 2, writes: [gpu0] })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const queued = yield* pool("QueuePrompt", { workflow: loading(a.filename) }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      assert.isTrue(Option.exists(yield* directory.get(queued.promptId), (owner) => owner.backendId === gpu1))
      assert.deepStrictEqual(yield* fileOn(gpu1, a), Array.fromIterable(first))
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a file no backend in the pool holds to ComfyUI", () =>
    Effect.gen(function* () {
      const { directory, pool, sent } = yield* poolOf({ size: 2, writes: [gpu1] })
      // Recorded on a backend that has since left the pool.
      const gone: ComfySchema.ImageRef = { filename: "gone.png", subfolder: "", type: "input" }
      yield* directory.recordArtifact(gone, PoolSchema.BackendId.make("gpu-9"))
      // Never uploaded through the pool: `cat.png` is on every fake already.
      yield* pool("QueuePrompt", { workflow: loadingBoth(gone.filename, "cat.png") })
      assert.deepStrictEqual(
        Array.filter(sent, (entry) => isUpload(entry) || isDownload(entry)),
        []
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a write that loads outputs on the backends holding them all", () =>
    Effect.gen(function* () {
      const { directory, pool, put, sent, sentTo } = yield* poolOf({
        size: 3,
        writes: [gpu2, gpu1, gpu0]
      })
      yield* put(gpu0, output("big_00001_.png"))
      yield* put(gpu1, output("big_00001_.png"))
      yield* put(gpu1, output("small_00001_.png"))
      yield* directory.recordArtifact(output("big_00001_.png"), gpu0)
      const big = yield* Effect.fromOption(yield* directory.getArtifact(output("big_00001_.png")))
      yield* directory.recordCopy(output("big_00001_.png"), big.version, gpu1)
      yield* directory.recordArtifact(output("small_00001_.png"), gpu1)

      // gpu-1 alone holds both, so the router is offered it alone.
      const both = yield* pool("QueuePrompt", {
        workflow: loadingBoth("big_00001_.png [output]", "small_00001_.png [output]")
      })
      assert.isTrue(Option.exists(yield* directory.get(both.promptId), (owner) => owner.backendId === gpu1))

      // No backend holds both: the write is the router's to place, and
      // ComfyUI's to fail where an output is missing.
      yield* directory.recordArtifact(output("big_00001_.png"), gpu0)
      const apart = yield* Effect.flip(
        pool("QueuePrompt", { workflow: loadingBoth("big_00001_.png [output]", "small_00001_.png [output]") })
      )
      assert.instanceOf(apart, ComfyError.PromptValidationError)
      assert.deepStrictEqual(
        Array.map(ComfyError.missingInputFiles(apart), (missing) => missing.file),
        ["big_00001_.png [output]", "small_00001_.png [output]"]
      )
      assert.strictEqual(sentTo(gpu2, "queue"), 1)
      assert.deepStrictEqual(
        Array.filter(sent, (entry) => isUpload(entry) || isDownload(entry)),
        []
      )
    }).pipe(Effect.scoped)
  )

  it.effect("leaves an upload in place when a copy of the file it replaces was on its way there", () =>
    Effect.gen(function* () {
      const copying = yield* Latch.make(false)
      const goOn = yield* Latch.make(false)
      const held = yield* Ref.make(true)
      const { directory, fileOn, pool, sentTo } = yield* poolOf({
        size: 2,
        writes: [gpu1],
        // The first upload to gpu-1 is the copy.
        before: (sent) =>
          sent.backend === gpu1 && isUpload(sent)
            ? Effect.flatMap(Ref.getAndSet(held, false), (hold) =>
                hold ? Effect.andThen(copying.open, goOn.await) : Effect.void
              )
            : Effect.void
      })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const write = yield* Effect.forkChild(pool("QueuePrompt", { workflow: loading(a.filename) }))
      yield* copying.await
      const upload = yield* Effect.forkChild(
        pool("UploadImage", { image: second, filename: "a.png", overwrite: true }).pipe(
          PoolRouting.withBackend("gpu-1")
        )
      )
      yield* Effect.forEach(Array.range(1, 50), () => Effect.yieldNow, { discard: true })
      assert.strictEqual(sentTo(gpu1, "upload"), 1, "the upload waits for the copy")
      yield* goOn.open
      yield* Fiber.join(write)
      yield* Fiber.join(upload)
      assert.deepStrictEqual(yield* fileOn(gpu1, a), Array.fromIterable(second))
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("copies a file again when it was replaced where the copy was read from", () =>
    Effect.gen(function* () {
      const copying = yield* Latch.make(false)
      const goOn = yield* Latch.make(false)
      const { directory, fileOn, pool } = yield* poolOf({
        size: 2,
        writes: [gpu1],
        before: (sent) =>
          sent.backend === gpu1 && isUpload(sent) ? Effect.andThen(copying.open, goOn.await) : Effect.void
      })
      const a = yield* pool("UploadImage", { image: first, filename: "a.png" }).pipe(PoolRouting.withBackend("gpu-0"))
      const write = yield* Effect.forkChild(pool("QueuePrompt", { workflow: loading(a.filename) }))
      yield* copying.await
      yield* pool("UploadImage", { image: second, filename: "a.png", overwrite: true }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      yield* goOn.open
      yield* Fiber.join(write)
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu0], "gpu-1 has the old file")
      yield* pool("QueuePrompt", { workflow: loading(a.filename) })
      assert.deepStrictEqual(yield* fileOn(gpu1, a), Array.fromIterable(second))
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu0, gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("reports a holder that cannot be reached rather than another's 404", () =>
    Effect.gen(function* () {
      const { directory, pool } = yield* poolOf({
        size: 2,
        writes: [gpu0],
        refuses: (sent) => sent.backend === gpu1 && isDownload(sent)
      })
      const gone = output("gone_00001_.png")
      yield* directory.recordArtifact(gone, gpu0)
      const { version } = yield* Effect.fromOption(yield* directory.getArtifact(gone))
      yield* directory.recordCopy(gone, version, gpu1)
      const error = yield* Effect.flip(pool("GetImage", gone))
      assert.isTrue(isRequestError(error) && Predicate.isTagged(error.reason, "ComfyUnreachable"))
    }).pipe(Effect.scoped)
  )

  it.effect("sends a mask to a backend with a copy of its original that takes work", () =>
    Effect.gen(function* () {
      const { backends, directory, pool } = yield* poolOf({ size: 2, writes: [gpu1] })
      const a = yield* pool("UploadImage", { image: FakeComfy.imageBytes, filename: "a.png" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      yield* pool("QueuePrompt", { workflow: loading(a.filename) })
      assert.deepStrictEqual(yield* directory.locateArtifact(a), [gpu0, gpu1])
      yield* backends.drain(gpu0)
      const mask = yield* pool("UploadMask", { image: FakeComfy.imageBytes, filename: "mask.png", originalRef: a })
      assert.deepStrictEqual(yield* directory.locateArtifact(mask), [gpu1])
    }).pipe(Effect.scoped)
  )
})

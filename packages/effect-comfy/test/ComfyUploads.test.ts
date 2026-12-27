import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Effect,
  Fiber,
  Latch,
  Layer,
  Option,
  PubSub,
  Ref,
  Schema,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema, ComfyUploads } from "../src/index.ts"
import { ComfyBackends, ComfyPool, ComfyRouter, PoolSchema } from "../src/pool/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import type { ApiWorkflow } from "../src/workflow/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"

// The requests to `/upload/image` on their way to the fake, and a gate they
// wait at, open unless a test closes it. `checks` counts the reads of
// `ComfyConnection.connects`, which an upload makes before it looks for a
// request of its bytes under way.
class Requests extends Context.Service<
  Requests,
  {
    readonly count: Ref.Ref<number>
    readonly gate: Latch.Latch
    readonly arrived: Deferred.Deferred<void>
    readonly checks: SubscriptionRef.SubscriptionRef<number>
  }
>()("effect-comfy/test/ComfyUploads/Requests") {}

const isUpload = (request: { readonly url: string }) => String.endsWith(request.url, "/api/upload/image")

// `ComfyUploads` over a client of the in-memory fake whose connection counts
// the uploads it sends. The connection is the fake's own otherwise, so it
// connects and reconnects as the fake's does.
const Counted = Layer.unwrap(
  Effect.gen(function* () {
    const connection = yield* ComfyConnection.ComfyConnection
    const requests = Requests.of({
      count: yield* Ref.make(0),
      gate: yield* Latch.make(true),
      arrived: yield* Deferred.make<void>(),
      checks: yield* SubscriptionRef.make(0)
    })
    const counted = ComfyConnection.ComfyConnection.of({
      ...connection,
      connects: Effect.andThen(
        SubscriptionRef.update(requests.checks, (n) => n + 1),
        connection.connects
      ),
      http: HttpClient.tapRequest(connection.http, (request) =>
        isUpload(request)
          ? Effect.andThen(
              Ref.update(requests.count, (n) => n + 1),
              Effect.andThen(Deferred.succeed(requests.arrived, undefined), requests.gate.await)
            )
          : Effect.void
      )
    })
    return ComfyUploads.layer.pipe(
      // Fresh: the fake's client is built from the same layer, over its own connection.
      Layer.provideMerge(Layer.fresh(ComfyClient.layerFromConnection)),
      Layer.provideMerge(Layer.succeed(ComfyConnection.ComfyConnection, counted)),
      Layer.merge(Layer.succeed(Requests, requests))
    )
  })
)

const Env = Counted.pipe(Layer.provideMerge(FakeComfy.layerClient))

const sent = Effect.flatMap(Requests, (requests) => Ref.get(requests.count))

const abc = new Uint8Array([0x61, 0x62, 0x63])
const abcHash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
const imageHash = "63bce011a0d5729c907aeef607253c95881d5110bdad290ea2d82dc8005ae159"

const input = (filename: string, subfolder = ""): ComfySchema.ImageRef => ({ filename, subfolder, type: "input" })

// Opens the socket, so that `ComfyConnection.connects` is 1 for the uploads after.
const connect = Effect.gen(function* () {
  const connection = yield* ComfyConnection.ComfyConnection
  const events = yield* connection.events
  // `Connected`, `Status` and `FeatureFlags`.
  yield* PubSub.takeBetween(events, 3, 3)
  return events
})

// Loads `image` and saves it, as an edit of a photo does.
const loading = (image: string) => ({
  ...Samples.upscale,
  "1": { class_type: "LoadImage", inputs: { image }, _meta: { title: "Photo" } }
})

// Uploads `bytes`, then runs a workflow that loads them, counting its runs.
const editOf = (bytes: Uint8Array, runs: Ref.Ref<number>) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const uploads = yield* ComfyUploads.ComfyUploads
    yield* Ref.update(runs, (n) => n + 1)
    const ref = yield* uploads.upload(bytes)
    return ComfySchema.imagesOf(
      yield* ComfySchema.outputsOf(comfy("Run", { workflow: loading(ComfySchema.filePath(ref)) })),
      { nodeId: "3" }
    )
  })

const isPromptValidationError = Schema.is(ComfyError.PromptValidationError)

const missingFiles = (error: unknown) =>
  isPromptValidationError(error) ? Array.map(ComfyError.missingInputFiles(error), (missing) => missing.file) : []

const storedNames = Effect.map(
  Effect.flatMap(FakeComfy.Fake, (fake) => fake.uploads),
  (stored) => Array.map(stored, (file) => file.file.filename)
)

layer(Env, { buildPerTest: true })("ComfyUploads", (it) => {
  it.effect("names bytes by their SHA-256 and sends the same bytes once", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const first = yield* uploads.upload(FakeComfy.imageBytes)
      const again = yield* uploads.upload(FakeComfy.imageBytes, { filename: "photo.png" })
      assert.deepStrictEqual(first, input(`${imageHash}.png`))
      assert.deepStrictEqual(again, first)
      assert.strictEqual(yield* sent, 1)
      const stored = yield* Effect.flatMap(FakeComfy.Fake, (fake) => fake.uploads)
      assert.deepStrictEqual(stored, [{ file: first, bytes: FakeComfy.imageBytes }])
    })
  )

  it.effect("names other bytes otherwise, taking an extension from the bytes, else from the file name", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const names = yield* Effect.forEach(
        [
          uploads.upload(abc),
          uploads.upload(abc, { filename: "Clip.MP4" }),
          uploads.upload(abc, { filename: "frames/archive.tar.gz" }),
          // Python's splitext: no extension in a name that is all dots before it.
          uploads.upload(abc, { filename: ".mp4" }),
          // An extension with other characters is not taken.
          uploads.upload(abc, { filename: "clip.m-p4" }),
          // The bytes are a PNG, whatever the name says.
          uploads.upload(FakeComfy.imageBytes, { filename: "photo.jpg" }),
          uploads.upload(FakeComfy.previewBytes, { filename: "photo.png" })
        ],
        (upload) => Effect.map(upload, (ref) => ref.filename)
      )
      assert.deepStrictEqual(names, [
        abcHash,
        `${abcHash}.mp4`,
        `${abcHash}.gz`,
        abcHash,
        abcHash,
        `${imageHash}.png`,
        "474ebe266cd7f9ed28807fa3fdfe0c04cdb3cef9313cdda5c08b15910fcc8184.jpg"
      ])
      // One request per name.
      assert.strictEqual(yield* sent, 5)
    })
  )

  it.effect("keeps an upload to a subfolder apart from one of the same bytes elsewhere", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const top = yield* uploads.upload(FakeComfy.imageBytes)
      const edits = yield* uploads.upload(FakeComfy.imageBytes, { subfolder: "edits" })
      assert.deepStrictEqual(edits, input(`${imageHash}.png`, "edits"))
      assert.strictEqual(ComfySchema.filePath(edits), `edits/${imageHash}.png`)
      assert.deepStrictEqual(yield* uploads.upload(FakeComfy.imageBytes), top)
      assert.deepStrictEqual(yield* uploads.upload(FakeComfy.imageBytes, { subfolder: "edits" }), edits)
      assert.strictEqual(yield* sent, 2)
    })
  )

  it.effect("sends uploads of the same bytes at the same time as one request", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const requests = yield* Requests
      yield* requests.gate.close
      const first = yield* Effect.forkChild(uploads.upload(FakeComfy.imageBytes))
      yield* Deferred.await(requests.arrived)
      // The first request waits at the gate while the others start. Each of
      // them has checked the connection, and found no upload kept, once the
      // count of checks went up by two: from there it waits for the first.
      const checked = yield* SubscriptionRef.get(requests.checks)
      const others = yield* Effect.forkChild(
        Effect.all([uploads.upload(FakeComfy.imageBytes), uploads.upload(FakeComfy.imageBytes)], { concurrency: 2 })
      )
      yield* Stream.runHead(Stream.filter(SubscriptionRef.changes(requests.checks), (n) => n >= checked + 2))
      yield* requests.gate.open
      const ref = yield* Fiber.join(first)
      assert.deepStrictEqual(yield* Fiber.join(others), [ref, ref])
      assert.strictEqual(yield* sent, 1)
    })
  )

  it.effect("sends an upload again once the socket connects again, the first connection included", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      // Made before the socket ever connected.
      yield* uploads.upload(FakeComfy.imageBytes)
      const events = yield* connect
      yield* uploads.upload(FakeComfy.imageBytes)
      yield* uploads.upload(FakeComfy.imageBytes)
      assert.strictEqual(yield* sent, 2)
      // Up for a second, so the socket is opened again as soon as it closes.
      yield* TestClock.adjust("1 second")
      yield* fake.dropSockets
      yield* PubSub.take(events)
      assert.strictEqual(yield* connection.connects, 2)
      yield* uploads.upload(FakeComfy.imageBytes)
      yield* uploads.upload(FakeComfy.imageBytes)
      assert.strictEqual(yield* sent, 3)
    }).pipe(Effect.scoped)
  )

  it.effect("sends again an upload it evicted, or every upload after clear", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const image = yield* uploads.upload(FakeComfy.imageBytes)
      yield* uploads.upload(abc)
      // A file it never uploaded changes nothing.
      yield* uploads.evict(input("cat.png"))
      yield* uploads.evict(image)
      yield* uploads.upload(FakeComfy.imageBytes)
      yield* uploads.upload(abc)
      assert.strictEqual(yield* sent, 3)
      yield* uploads.clear
      yield* uploads.upload(FakeComfy.imageBytes)
      yield* uploads.upload(abc)
      assert.strictEqual(yield* sent, 5)
    })
  )

  it.effect("runs an edit once more when ComfyUI lost the file it uploaded, uploading the file again", () =>
    Effect.gen(function* () {
      const uploads = yield* ComfyUploads.ComfyUploads
      const fake = yield* FakeComfy.Fake
      const runs = yield* Ref.make(0)
      yield* connect
      assert.deepStrictEqual(yield* uploads.retryStale(editOf(FakeComfy.imageBytes, runs)), [FakeComfy.outputImage])
      yield* fake.clearUploads
      assert.deepStrictEqual(yield* uploads.retryStale(editOf(FakeComfy.imageBytes, runs)), [FakeComfy.outputImage])
      assert.strictEqual(yield* Ref.get(runs), 3)
      assert.strictEqual(yield* sent, 2)
      assert.deepStrictEqual(yield* storedNames, [`${imageHash}.png`])
      // Without the helper, the cache still names a file ComfyUI lacks.
      yield* fake.clearUploads
      const stale = yield* Effect.flip(editOf(FakeComfy.imageBytes, runs))
      assert.deepStrictEqual(missingFiles(stale), [`${imageHash}.png`])
    }).pipe(Effect.scoped)
  )

  it.effect("knows a file ComfyUI renamed, having another under its content name", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const uploads = yield* ComfyUploads.ComfyUploads
      const fake = yield* FakeComfy.Fake
      const runs = yield* Ref.make(0)
      yield* comfy("UploadImage", { image: abc, filename: `${imageHash}.png` })
      const ref = yield* uploads.upload(FakeComfy.imageBytes)
      assert.strictEqual(ref.filename, `${imageHash} (1).png`)
      yield* fake.clearUploads
      assert.deepStrictEqual(yield* uploads.retryStale(editOf(FakeComfy.imageBytes, runs)), [FakeComfy.outputImage])
      assert.strictEqual(yield* Ref.get(runs), 2)
    })
  )

  it.effect("gives back a second failure for a lost file, and does not run again for other errors", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const uploads = yield* ComfyUploads.ComfyUploads
      const fake = yield* FakeComfy.Fake
      const runs = yield* Ref.make(0)
      const counted = <A, E>(effect: Effect.Effect<A, E>) =>
        uploads.retryStale(
          Effect.andThen(
            Ref.update(runs, (n) => n + 1),
            effect
          )
        )
      const queue = (workflow: ApiWorkflow.ApiWorkflow) => comfy("QueuePrompt", { workflow })

      // Uploaded before the effect, so the second run names the lost file too.
      const ref = yield* uploads.upload(FakeComfy.imageBytes)
      yield* fake.clearUploads
      const lost = yield* Effect.flip(counted(queue(loading(ComfySchema.filePath(ref)))))
      assert.deepStrictEqual(missingFiles(lost), [`${imageHash}.png`])
      assert.strictEqual(yield* Ref.get(runs), 2)
      // The helper forgot it, so the next upload sends it.
      yield* uploads.upload(FakeComfy.imageBytes)
      assert.strictEqual(yield* sent, 2)

      // A file `upload` did not name, a node with a missing input, and an error of
      // the caller's own.
      yield* Ref.set(runs, 0)
      const notOurs = yield* Effect.flip(counted(queue(loading("gone.png"))))
      assert.deepStrictEqual(missingFiles(notOurs), ["gone.png"])
      const badNode = yield* Effect.flip(counted(queue({ "1": { class_type: "BadNode", inputs: {} } })))
      assert.isTrue(isPromptValidationError(badNode))
      assert.deepStrictEqual(missingFiles(badNode), [])
      assert.strictEqual(yield* Effect.flip(counted(Effect.fail("own error"))), "own error")
      assert.strictEqual(yield* Ref.get(runs), 3)
    })
  )
})

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const fakeBackend = Effect.map(Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))), (context) => ({
  fake: Context.get(context, FakeComfy.Fake),
  url: Context.get(context, ComfyConnection.ComfyConnection).baseUrl
}))

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

layer(PlatformLayer, { buildPerTest: true })("ComfyUploads over a pool", (it) => {
  it.effect("uploads a lost file again through a pool that copies it between local disks", () =>
    Effect.gen(function* () {
      const backends = [
        { id: gpu0, ...(yield* fakeBackend) },
        { id: gpu1, ...(yield* fakeBackend) }
      ] as const
      // Each upload the pool sends a backend, its own and the copies it makes.
      const posted = yield* Ref.make<ReadonlyArray<PoolSchema.BackendId>>([])
      const counting = Layer.effect(
        HttpClient.HttpClient,
        Effect.map(HttpClient.HttpClient, (client) =>
          // Past each connection's own steps, where the request's URL is whole.
          HttpClient.transform(client, (own, request) => {
            const origin = new URL(request.url).origin
            const backend = Array.findFirst(backends, (entry) => entry.url.origin === origin)
            return Option.isSome(backend) && isUpload(request)
              ? Effect.andThen(
                  Ref.update(posted, (ids) => [...ids, backend.value.id]),
                  own
                )
              : own
          })
        )
      )
      // Uploads go to gpu-0, runs to gpu-1, so every run needs a copy.
      const router = Layer.succeed(
        ComfyRouter.ComfyRouter,
        ComfyRouter.ComfyRouter.of({
          route: (request, candidates) =>
            Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) => {
              const wanted = request.procedure === "UploadImage" ? gpu0 : gpu1
              const offered = Array.map(eligible, (snapshot) => snapshot.id)
              return Array.contains(offered, wanted) ? Array.of(wanted) : offered
            })
        })
      )
      const pool = ComfyBackends.layer(
        { [gpu0]: { connection: { baseUrl: backends[0].url } }, [gpu1]: { connection: { baseUrl: backends[1].url } } },
        { healthCheckInterval: false }
      ).pipe(Layer.provide(counting))
      const context = yield* Layer.build(
        ComfyUploads.layer.pipe(
          Layer.provideMerge(ComfyPool.layerComfyClient()),
          Layer.provide(Layer.mergeAll(pool, router))
        )
      )
      const uploads = Context.get(context, ComfyUploads.ComfyUploads)
      const runs = yield* Ref.make(0)
      const edit = uploads.retryStale(editOf(FakeComfy.imageBytes, runs)).pipe(Effect.provideContext(context))

      assert.deepStrictEqual(yield* edit, [{ ...FakeComfy.outputImage, backend: "gpu-1" }])
      assert.deepStrictEqual(yield* edit, [{ ...FakeComfy.outputImage, backend: "gpu-1" }])
      assert.deepStrictEqual(yield* Ref.get(posted), [gpu0, gpu1])
      assert.strictEqual(yield* Ref.get(runs), 2)

      // Both disks cleaned: the run on gpu-1 is refused, and the second one
      // uploads to gpu-0 again, which the pool copies to gpu-1 again.
      yield* Effect.forEach(backends, (backend) => backend.fake.clearUploads, { discard: true })
      assert.deepStrictEqual(yield* edit, [{ ...FakeComfy.outputImage, backend: "gpu-1" }])
      assert.strictEqual(yield* Ref.get(runs), 4)
      assert.deepStrictEqual(yield* Ref.get(posted), [gpu0, gpu1, gpu0, gpu1])
      for (const backend of backends) {
        const stored = yield* backend.fake.uploads
        assert.deepStrictEqual(
          Array.map(stored, (file) => file.file.filename),
          [`${imageHash}.png`]
        )
      }
    }).pipe(Effect.scoped)
  )
})

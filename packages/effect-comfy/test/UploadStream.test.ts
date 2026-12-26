import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  Stream
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse
} from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfyRpcs, UploadStream } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"
import { listen } from "./listen.ts"

// `size` bytes that differ from one place to the next, so pieces out of order show.
const patterned = (size: number) => new Uint8Array(Array.makeBy(size, (index) => index % 251))

// `bytes` in pieces of `size`, as a file read from disk comes.
const inPieces = (bytes: Uint8Array, size: number) =>
  Stream.fromIterable(
    Array.makeBy(Math.ceil(bytes.length / size), (index) => bytes.subarray(index * size, (index + 1) * size))
  )

class Unreadable extends Schema.TaggedError<Unreadable, { readonly brand: unique symbol }>()("Unreadable", {}) {}

const isUploadTooLarge = Schema.is(ComfyError.UploadTooLarge)

layer(FakeComfy.layerClient, { buildPerTest: true })("UploadStream", (it) => {
  it.effect("direct streams a file to ComfyUI, which stores it whole", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const video = patterned(300 * 1024 + 11)
      const ref = yield* UploadStream.direct({ image: inPieces(video, 7 * 1024), filename: "clip.mp4" })
      assert.deepStrictEqual(ref, { filename: "clip.mp4", subfolder: "", type: "input" })
      assert.isTrue(Bytes.Equivalence(yield* comfy("GetImage", ref), video))

      // The fields go as UploadImage sends them: a second file of the name is
      // numbered, unless it replaces the first.
      const other = patterned(10)
      const numbered = yield* UploadStream.direct({
        image: Stream.make(other),
        filename: "clip.mp4",
        subfolder: "takes",
        type: "output"
      })
      assert.deepStrictEqual(numbered, { filename: "clip.mp4", subfolder: "takes", type: "output" })
      const again = yield* UploadStream.direct({
        image: Stream.make(video),
        filename: "clip.mp4",
        subfolder: "takes",
        type: "output"
      })
      assert.strictEqual(again.filename, "clip (1).mp4")
      const replaced = yield* UploadStream.direct({
        image: Stream.make(video),
        filename: "clip.mp4",
        subfolder: "takes",
        type: "output",
        overwrite: true
      })
      assert.strictEqual(replaced.filename, "clip.mp4")
      assert.isTrue(Bytes.Equivalence(yield* comfy("GetImage", replaced), video))
    })
  )

  it.effect("direct refreshes the queries that UploadImage does", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { reactivity } = yield* ComfyConnection.ComfyConnection
      const { woken } = yield* listen(reactivity, ComfyRpcs.allReactivityKeys)
      yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "note.png" })
      const refreshed = yield* woken
      assert.isTrue(Record.has(refreshed, ComfyRpcs.ReactivityKeys.objectInfo))
      yield* UploadStream.direct({ image: Stream.make(FakeComfy.imageBytes), filename: "streamed.png" })
      assert.deepStrictEqual(yield* woken, refreshed)
      yield* Effect.flip(UploadStream.direct({ image: Stream.fail("unplugged"), filename: "streamed.png" }))
      assert.deepStrictEqual(yield* woken, {})
    }).pipe(Effect.scoped)
  )

  it.effect("direct sends a file name as UploadImage does, quotes and line breaks too", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const filename = 'say "hi"\r\nnow ünïcode.png'
      const sent = yield* comfy("UploadImage", { image: patterned(5), filename })
      const streamed = yield* UploadStream.direct({ image: Stream.make(patterned(6)), filename, overwrite: true })
      assert.strictEqual(streamed.filename, sent.filename)
    })
  )

  it.effect("direct fails as the stream did, and ComfyUI stores nothing", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const breaking = Stream.concat(Stream.make(patterned(1024)), Stream.fail(new Unreadable()))
      const error = yield* Effect.flip(UploadStream.direct({ image: breaking, filename: "broken.mp4" }))
      assert.instanceOf(error, Unreadable)
      assert.deepStrictEqual(yield* fake.uploads, [])
    })
  )

  it.effect("direct dies as the stream did", () =>
    Effect.gen(function* () {
      const breaking = Stream.concat(Stream.make(patterned(1024)), Stream.die("disk gone"))
      const exit = yield* Effect.exit(UploadStream.direct({ image: breaking, filename: "broken.mp4" }))
      assert.deepStrictEqual(Exit.findDefect(exit), Result.succeed("disk gone"))
    })
  )

  it.effect("direct fails as the stream did when the client reads the body before it sends it", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      // As `FetchHttpClient` does where the runtime cannot stream a body and
      // `StreamBodyFallback` is `buffer`.
      const buffering = HttpClient.transform(connection.http, (answer, request) =>
        Predicate.isTagged(request.body, "Stream")
          ? request.body.stream.pipe(
              Stream.mapError(
                (cause) =>
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.EncodeError({ request, cause })
                  })
              ),
              Stream.runDrain,
              Effect.andThen(answer)
            )
          : answer
      )
      const breaking = Stream.concat(Stream.make(patterned(1024)), Stream.fail(new Unreadable()))
      const error = yield* Effect.flip(
        UploadStream.direct({ image: breaking, filename: "broken.mp4" }).pipe(
          Effect.provideService(ComfyConnection.ComfyConnection, { ...connection, http: buffering })
        )
      )
      assert.instanceOf(error, Unreadable)
    })
  )

  it.effect("buffered dies with InvalidOption for a maxBytes that is no number of bytes", () =>
    Effect.gen(function* () {
      for (const maxBytes of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
        const exit = yield* Effect.exit(UploadStream.buffered({ image: Stream.empty, filename: "a.png", maxBytes }))
        const defect = Result.getOrUndefined(Exit.findDefect(exit))
        assert.isTrue(Schema.is(ComfyConnection.InvalidOption)(defect) && defect.option === "maxBytes")
      }
    })
  )

  it.effect("buffered collects a stream and uploads it through the client", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const photo = patterned(40 * 1024)
      const ref = yield* UploadStream.buffered({
        image: inPieces(photo, 1000),
        filename: "photo.png",
        subfolder: "a",
        maxBytes: photo.length
      })
      assert.deepStrictEqual(ref, { filename: "photo.png", subfolder: "a", type: "input" })
      assert.isTrue(Bytes.Equivalence(yield* comfy("GetImage", ref), photo))
    })
  )

  it.effect("buffered stops reading at maxBytes and sends nothing", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const pulled = yield* Ref.make(0)
      const endless = Stream.forever(Stream.make(patterned(1000))).pipe(
        Stream.tap(() => Ref.update(pulled, (n) => n + 1))
      )
      const error = yield* Effect.flip(
        UploadStream.buffered({ image: endless, filename: "endless.mp4", maxBytes: 4500 })
      )
      assert.isTrue(isUploadTooLarge(error))
      assert.deepStrictEqual(error, new ComfyError.UploadTooLarge({ filename: "endless.mp4", maxBytes: 4500 }))
      assert.strictEqual(
        error.message,
        `"endless.mp4" is larger than 4500 bytes, the most an upload sent as one call may hold; UploadStream.direct streams a file to ComfyUI without holding it`
      )
      assert.strictEqual(yield* Ref.get(pulled), 5)
      assert.deepStrictEqual(yield* fake.uploads, [])
      // A file of exactly maxBytes is held and sent.
      const exact = yield* UploadStream.buffered({
        image: Stream.make(patterned(4500)),
        filename: "exact.mp4",
        maxBytes: 4500
      })
      assert.strictEqual(exact.filename, "exact.mp4")
    })
  )
})

// A ComfyUI that tells when the first bytes of an upload arrive, and counts
// the bytes of the body.
const countingUploads = (arrived: Deferred.Deferred<void>, received: Ref.Ref<number>) =>
  HttpRouter.serve(
    HttpRouter.add(
      "POST",
      "/api/upload/image",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        yield* Stream.runForEach(request.stream, (chunk) =>
          Effect.andThen(
            Deferred.succeed(arrived, undefined),
            Ref.update(received, (total) => total + chunk.length)
          )
        )
        return HttpServerResponse.jsonUnsafe({ name: "big.mp4", subfolder: "", type: "input" })
      }).pipe(Effect.orDie)
    ),
    { disableListenLog: true, disableLogger: true }
  ).pipe(Layer.provideMerge(nodeHttpServer))

layer(Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor))(
  "UploadStream.direct over TCP",
  (it) => {
    it.effect("sends the first bytes before the stream has given the rest", () =>
      Effect.gen(function* () {
        const arrived = yield* Deferred.make<void>()
        const received = yield* Ref.make(0)
        const server = yield* Layer.build(countingUploads(arrived, received))
        const address = Context.get(server, HttpServer.HttpServer).address
        const port = "port" in address ? address.port : yield* Effect.die("the test server listens on TCP")
        const connection = yield* Layer.build(ComfyConnection.layer({ baseUrl: new URL(`http://127.0.0.1:${port}`) }))
        // The rest comes only once ComfyUI has the start: an upload that held
        // the file before sending it would wait forever.
        const image = Stream.concat(
          Stream.make(patterned(1024)),
          Stream.fromEffect(Effect.as(Deferred.await(arrived), patterned(2048)))
        )
        const ref = yield* UploadStream.direct({ image, filename: "big.mp4" }).pipe(Effect.provide(connection))
        assert.strictEqual(ref.filename, "big.mp4")
        assert.isAbove(yield* Ref.get(received), 1024 + 2048)
      }).pipe(Effect.scoped)
    )
  }
)

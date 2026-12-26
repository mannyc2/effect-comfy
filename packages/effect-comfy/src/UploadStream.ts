/**
 * Uploads whose bytes come as a `Stream`, such as a video read from disk.
 *
 * Effect RPC sends a call's payload as one message, so an upload through a
 * host, a pool or any other `ComfyClient` is held whole before it is sent.
 * Two functions take a stream, and which one a program calls says where the
 * file goes:
 *
 * - `direct` streams the file to the ComfyUI a `ComfyConnection` reaches, as
 *   `multipart/form-data`, holding no more than a chunk of it at a time. It
 *   needs a runtime that streams a request body: Node, Bun and Deno do; a
 *   browser does not, as Chrome streams one only over HTTP/2 and ComfyUI
 *   speaks HTTP/1.1.
 * - `buffered` collects the file, up to `maxBytes`, and sends it with
 *   `UploadImage` through whatever `ComfyClient` the program has. The call
 *   must fit in one message wherever it goes: a host takes 100 MiB over HTTP
 *   (`maxBodySize`), a WebSocket message as large as its server allows
 *   (100 MiB in Node, 32 MiB under `comfy serve`), and JSON, the default
 *   serialization, sends the bytes as base64, a third larger.
 *
 * Either way ComfyUI reads the whole upload before it stores it, and refuses
 * one larger than its `--max-upload-size` (100 MiB unless ComfyUI was started
 * with another) with 413.
 *
 * @since 0.0.4
 */
import { Bytes, Cause, Effect, Formatter, Option, Ref, Stream, String } from "effect"
import { HttpBody } from "effect/http"
import * as ComfyClient from "./ComfyClient.ts"
import * as ComfyConnection from "./ComfyConnection.ts"
import { type ComfyRequestError, UploadTooLarge } from "./ComfyError.ts"
import type { FolderType, ImageRef } from "./ComfySchema.ts"
import { splitName } from "./internal/files.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Multipart from "./internal/multipart.ts"
import { storing } from "./internal/operations.ts"
import { secureRandom } from "./internal/random.ts"
import * as Wire from "./internal/wire.ts"

/**
 * A file to store in one of ComfyUI's folders, as `UploadImage` takes it but
 * with its bytes as a stream.
 *
 * @since 0.0.4
 * @category models
 */
export interface Upload<E> {
  readonly image: Stream.Stream<Uint8Array, E>
  readonly filename: string
  readonly subfolder?: string | undefined
  /** The folder it goes in: `input` when left out. */
  readonly type?: FolderType | undefined
  /**
   * Replace a file of the same name. Left out, that file stays, and the new
   * one is numbered (`clip (1).mp4`) unless it holds the same bytes.
   */
  readonly overwrite?: boolean | undefined
}

/**
 * Streams `upload` to ComfyUI's `POST /api/upload/image` over the `ComfyConnection`,
 * holding no more than one of its chunks at a time. A stream that fails
 * fails the upload with its own error, or its own defect, and ComfyUI stores
 * nothing. Interrupting the upload closes the request. One that is stored
 * invalidates the `ReactivityKeys` that `UploadImage` does.
 *
 * **Example** (Uploading a file as it is read)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { ComfyClient, UploadStream } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const program = Effect.gen(function* () {
 *   const ref = yield* UploadStream.direct({
 *     image: Stream.make(new Uint8Array([1, 2]), new Uint8Array([3])),
 *     filename: "clip.mp4"
 *   })
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return { ref, bytes: Array.from(yield* comfy("GetImage", ref)) }
 * })
 *
 * const uploaded = await Effect.runPromise(Effect.provide(program, FakeComfy.layerClient))
 * uploaded // => { ref: { filename: "clip.mp4", subfolder: "", type: "input" }, bytes: [1, 2, 3] }
 * ```
 *
 * @since 0.0.4
 * @category uploads
 */
export const direct = Effect.fnUntraced(function* <E>(
  upload: Upload<E>
): Effect.fn.Return<ImageRef, E | ComfyRequestError, ComfyConnection.ComfyConnection> {
  const boundary = `effect-comfy-${String.replaceAll(yield* (yield* secureRandom).uuidV4(), "-", "")}`
  // The client sees only that the body broke off, which it reports as no
  // answer, or, where it buffers the body, as a request it cannot encode; the
  // stream's own cause says why. A stream the client stops reading has none.
  const failure = yield* Ref.make(Option.none<Cause.Cause<E>>())
  const content = Stream.tapCause(upload.image, (cause) =>
    Cause.hasInterruptsOnly(cause) ? Effect.void : Ref.set(failure, Option.some(cause))
  )
  const { filename, subfolder } = splitName(upload)
  const fields: Array<readonly [name: string, value: string]> = [["type", upload.type ?? "input"]]
  if (subfolder !== undefined) {
    fields.push(["subfolder", subfolder])
  }
  if (upload.overwrite !== undefined) {
    fields.push(["overwrite", upload.overwrite ? "true" : "false"])
  }
  const body = Multipart.body(boundary, { fields, file: { name: "image", filename, content } })
  const { http, reactivity } = yield* ComfyConnection.ComfyConnection
  const client = ComfyHttp.statusOkClient(http)
  return yield* client.post("/api/upload/image", { body: HttpBody.stream(body, Multipart.contentType(boundary)) }).pipe(
    Effect.flatMap((response) => ComfyHttp.decodeJson(response, Wire.Uploaded)),
    Effect.catchCause((cause) =>
      Effect.flatMap(Ref.get(failure), (failed) =>
        Effect.failCause<E | ComfyRequestError>(Option.getOrElse(failed, () => cause))
      )
    ),
    storing(reactivity)
  )
})

/**
 * Collects `upload` and sends it with `UploadImage` through the `ComfyClient`,
 * which may call ComfyUI directly or through a host or pool. It holds at most
 * `maxBytes`, which the caller picks to fit the message limits the module
 * lists: past it, it stops reading and fails with `UploadTooLarge`, sending
 * nothing. It dies with `ComfyConnection.InvalidOption` when `maxBytes` is not
 * a whole number of bytes, 0 or more.
 *
 * **Example** (Uploading a stream through any client)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { ComfyError, UploadStream } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const ref = await Effect.runPromise(
 *   Effect.provide(
 *     UploadStream.buffered({
 *       image: Stream.make(new Uint8Array([1, 2, 3])),
 *       filename: "small.png",
 *       maxBytes: 16 * 1024 * 1024
 *     }),
 *     FakeComfy.layerClient
 *   )
 * )
 * ref.filename // => "small.png"
 *
 * const tooLarge = await Effect.runPromise(
 *   Effect.provide(
 *     Effect.flip(
 *       UploadStream.buffered({
 *         image: Stream.forever(Stream.make(new Uint8Array(1024))),
 *         filename: "endless.mp4",
 *         maxBytes: 4096
 *       })
 *     ),
 *     FakeComfy.layerClient
 *   )
 * )
 * tooLarge instanceof ComfyError.UploadTooLarge // => true
 * ```
 *
 * @since 0.0.4
 * @category uploads
 */
export const buffered = Effect.fnUntraced(function* <E>(
  upload: Upload<E> & { readonly maxBytes: number }
): Effect.fn.Return<ImageRef, E | UploadTooLarge | ComfyRequestError, ComfyClient.ComfyClient> {
  const { maxBytes } = upload
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    return yield* Effect.die(
      new ComfyConnection.InvalidOption({
        option: "maxBytes",
        value: Formatter.format(maxBytes),
        expected: "a whole number of bytes, 0 or more"
      })
    )
  }
  const held = yield* Stream.runFoldEffect(
    upload.image,
    (): { readonly chunks: Array<Uint8Array>; readonly size: number } => ({ chunks: [], size: 0 }),
    (collected, chunk) => {
      const size = collected.size + chunk.length
      if (size > maxBytes) {
        return Effect.fail(new UploadTooLarge({ filename: upload.filename, maxBytes }))
      }
      collected.chunks.push(chunk)
      return Effect.succeed({ chunks: collected.chunks, size })
    }
  )
  const comfy = yield* ComfyClient.ComfyClient
  return yield* comfy("UploadImage", {
    image: Bytes.concat(held.chunks),
    filename: upload.filename,
    subfolder: upload.subfolder,
    type: upload.type,
    overwrite: upload.overwrite
  })
})

/**
 * Uploads named by their content, for a caller that sends ComfyUI the same
 * input many times: an app that edits a user's photo again and again, an eval
 * that loops over a dataset.
 *
 * `upload` names a file by the SHA-256 of its bytes, so the same bytes get the
 * same name whoever sends them, and sends it once: the same bytes uploaded
 * again cost no request while the cache keeps them, and uploads of the same
 * bytes at the same time share one request. `retryStale` runs an effect that
 * uploads and queues a workflow once more when ComfyUI refused the workflow for
 * a file `upload` named that it no longer has (a server that restarted, an
 * input folder someone cleaned), so that the second run uploads the file again.
 *
 * It works over any `ComfyClient`: one ComfyUI, a host, or a pool's
 * (`ComfyPool.layerComfyClient`, which under `storage: "local"` copies an
 * upload to the backend that runs a workflow loading it).
 *
 * `ComfyUploads` stays on `UploadImage` and Web Crypto SHA-256 rather than
 * moving to the Assets API: `--enable-assets` and `--enable-asset-hashing` are
 * off by default in ComfyUI 0.48.0, `LoadImage` takes a file path rather than
 * an asset id or hash, and `POST /api/assets` cannot guarantee a loadable
 * `input` path (bytes already in `models` or with non-previewable MIME types
 * such as `.exr` omit `preview_url`, bytes already in `output` stay in
 * `output` where a `storage: "local"` pool will not copy them across backends,
 * and the endpoint takes no `subfolder`). Meanwhile `POST /upload/image` works
 * on every ComfyUI, avoids rewriting identical bytes on disk, registers an
 * asset automatically when `--enable-assets` is on, and needs no pure-JS
 * BLAKE3 hasher.
 *
 * @since 0.0.4
 */
import { Array, Cache, Context, Duration, Effect, Layer, Option, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import { ComfyClient } from "./ComfyClient.ts"
import { ComfyConnection } from "./ComfyConnection.ts"
import { type ComfyRequestError, missingInputFiles, PromptValidationError } from "./ComfyError.ts"
import { filePath, type ImageRef } from "./ComfySchema.ts"
import { imageExtension } from "./internal/media.ts"

/**
 * @since 0.0.4
 * @category models
 */
export interface UploadOptions {
  /**
   * The file's own name, such as `clip.mp4`. Only its extension is used, for
   * bytes that are not a PNG, JPEG, WebP or GIF image, whose extension the
   * bytes give.
   */
  readonly filename?: string | undefined
  /** The folder in ComfyUI's input folder to upload to; the input folder itself when left out. */
  readonly subfolder?: string | undefined
}

/**
 * Content-addressed uploads to ComfyUI's input folder, over the provided
 * `ComfyClient`.
 *
 * - `upload(bytes, options?)` uploads `bytes` under their content name: the
 *   SHA-256 of the bytes in lowercase hex, then an extension, `png`, `jpg`,
 *   `webp` or `gif` for an image whose bytes say which it is, or else that of
 *   `options.filename` (in lower case, when it is letters and digits), or
 *   none. It gives the file as ComfyUI keeps it: the workflow's file input
 *   takes `ComfySchema.filePath(ref)`. It sends no `overwrite`, so that a file
 *   a prompt may be reading is never written again: ComfyUI keeps a file of
 *   that name with the same bytes and writes nothing, and stores the bytes as
 *   `name (1).ext` beside a different file of that name, which only another
 *   writer could have put there.
 * - `evict(ref)` forgets an upload, so the next `upload` of its bytes sends
 *   them again; `clear` forgets them all. An upload under way is kept when it
 *   ends.
 * - `retryStale(effect)` runs `effect`, and once more when it fails with a
 *   `PromptValidationError` whose missing files (`ComfyError.missingInputFiles`)
 *   include one with a content name, after forgetting those files. So upload
 *   inside `effect`: the second run uploads them again, where an upload made
 *   before `effect` is not made again. A second failure, and any other
 *   error, is `effect`'s.
 *
 * The cache holds the last 4096 uploads, in memory and without their bytes.
 * With a `ComfyConnection` in the layer's context, it also drops an upload
 * made before the WebSocket last connected (`ComfyConnection.connects`), its
 * first connection included: the server the socket connected to may have
 * restarted and lost its input folder. Without one, as with a remote client or
 * a pool's, only `retryStale` finds a file ComfyUI lost.
 *
 * **Example** (Uploading a photo once, and again after ComfyUI lost it)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer } from "effect"
 * import { ComfyClient, ComfySchema, ComfyUploads } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const edit = (photo: Uint8Array) =>
 *   Effect.gen(function* () {
 *     const comfy = yield* ComfyClient.ComfyClient
 *     const uploads = yield* ComfyUploads.ComfyUploads
 *     const run = Effect.flatMap(uploads.upload(photo), (ref) => {
 *       const workflow = { ...Samples.upscale, "1": { class_type: "LoadImage", inputs: { image: ComfySchema.filePath(ref) } } }
 *       return ComfySchema.outputsOf(comfy("Run", { workflow }))
 *     })
 *     return ComfySchema.imagesOf(yield* uploads.retryStale(run))
 *   })
 *
 * const program = Effect.gen(function* () {
 *   const fake = yield* FakeComfy.Fake
 *   yield* edit(FakeComfy.imageBytes)
 *   yield* fake.clearUploads
 *   const images = yield* edit(FakeComfy.imageBytes)
 *   return [images, (yield* fake.uploads).map((stored) => stored.file.filename)]
 * })
 *
 * // For a real ComfyUI: ComfyClient.layerFromConnection with Layer.provideMerge(ComfyConnection.layer({ baseUrl })).
 * const Env = ComfyUploads.layer.pipe(Layer.provideMerge(FakeComfy.layerClient))
 *
 * await Effect.runPromise(Effect.provide(program, Env)) // => [[FakeComfy.outputImage], ["63bce011a0d5729c907aeef607253c95881d5110bdad290ea2d82dc8005ae159.png"]]
 * ```
 *
 * @since 0.0.4
 * @category services
 */
export class ComfyUploads extends Context.Service<
  ComfyUploads,
  {
    readonly upload: (bytes: Uint8Array, options?: UploadOptions) => Effect.Effect<ImageRef, ComfyRequestError>
    readonly evict: (ref: ImageRef) => Effect.Effect<void>
    readonly clear: Effect.Effect<void>
    readonly retryStale: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  }
>()("effect-comfy/ComfyUploads") {}

// Enough for a dataset of thousands of images; an entry is a few hundred bytes.
const CAPACITY = 4096

// What one upload sends, given to the request `inFlight` makes for it. A
// service, not the key, so that it goes with the request: a key stays as long
// as its entry.
class Pending extends Context.Service<
  Pending,
  { readonly bytes: Uint8Array; readonly filename: string; readonly subfolder: string }
>()("effect-comfy/ComfyUploads/Pending") {}

// An upload ComfyUI answered, and `ComfyConnection.connects` before it was sent.
interface Uploaded {
  readonly ref: ImageRef
  readonly connects: number
}

// ComfyUI adds ` (1)` to the name when it has another file under it.
const contentName = /^[0-9a-f]{64}(?: \(\d+\))?(?:\.[0-9a-z]+)?$/u

const extensionPattern = /^[0-9a-z]+$/u

// The last part of a path, the name of the file in its folder.
const nameOf = (path: string): string => Option.getOrElse(Array.last(String.split(path, "/")), () => path)

// The extension of a file name, after its last `.`, as Python's
// `os.path.splitext` finds it (none in `.png`, which is all name), in lower
// case. One with anything but letters and digits is not taken.
const extensionOf = (filename: string): Option.Option<string> => {
  const name = nameOf(filename)
  return Option.flatMap(
    Option.filter(String.lastIndexOf(name, "."), (dot) => !/^\.*$/u.test(String.slice(name, 0, dot))),
    (dot) => {
      const extension = String.toLowerCase(String.slice(name, dot + 1))
      return extensionPattern.test(extension) ? Option.some(extension) : Option.none()
    }
  )
}

const isPromptValidationError = Schema.is(PromptValidationError)

// The files a failure says ComfyUI lacks whose names `upload` gives.
const staleFiles = (error: unknown): ReadonlyArray<string> =>
  isPromptValidationError(error)
    ? Array.dedupe(
        Array.filter(
          Array.map(missingInputFiles(error), (missing) => missing.file),
          (file) => contentName.test(nameOf(file))
        )
      )
    : []

/**
 * `ComfyUploads` over the provided `ComfyClient`, reading the
 * `ComfyConnection` too when there is one (see `ComfyUploads`).
 * `ComfyClient.layer` keeps its connection to itself; to give it to the cache,
 * build the client with `ComfyClient.layerFromConnection` and provide
 * `ComfyConnection.layer` with `Layer.provideMerge`.
 *
 * @since 0.0.4
 * @category layers
 */
export const layer: Layer.Layer<ComfyUploads, never, ComfyClient> = Layer.effect(
  ComfyUploads,
  Effect.gen(function* () {
    const comfy = yield* ComfyClient
    const { digestHex } = yield* Digest.Digest
    const connection = yield* Effect.serviceOption(ComfyConnection)
    const connects = Option.match(connection, {
      onNone: () => Effect.succeed(0),
      onSome: (provided) => provided.connects
    })
    const context = yield* Effect.context()

    // The uploads ComfyUI answered, by `filePath` of the content name. `send`
    // fills it, so `get` is never called.
    const uploaded = yield* Cache.make<string, Uploaded>({
      capacity: CAPACITY,
      lookup: () => Effect.die("ComfyUploads fills its cache as uploads end")
    })

    const keptNow = Effect.fnUntraced(function* (key: string) {
      const now = yield* connects
      const kept = yield* Cache.getSuccess(uploaded, key)
      return Option.filter(kept, (entry) => entry.connects === now)
    })

    const send = Effect.fnUntraced(function* (key: string) {
      // An upload that missed the kept ones just as another request of the
      // same content ended finds it here, rather than sending it again.
      const kept = yield* keptNow(key)
      if (Option.isSome(kept)) {
        return kept.value.ref
      }
      const { bytes, filename, subfolder } = yield* Pending
      const sentAt = yield* connects
      const ref = yield* comfy("UploadImage", { image: bytes, filename, subfolder })
      // Kept before this request's entry goes, so an upload that starts then
      // finds it. In the layer's context: an entry keeps the context it was
      // made in, and this request's holds the bytes. Invalidated first, so
      // that the entry moves to the end, the last to go.
      yield* Effect.updateContext<void, never, never, never>(
        Effect.andThen(Cache.invalidate(uploaded, key), Cache.set(uploaded, key, { ref, connects: sentAt })),
        () => context
      )
      return ref
    })

    // One request per content at a time: an upload of the same content while
    // one is under way waits for that one. An entry lasts while its request
    // runs, and the bytes go with it.
    const inFlight = yield* Cache.makeWith((key: string) => send(key), {
      capacity: Number.POSITIVE_INFINITY,
      timeToLive: () => Duration.zero,
      requireServicesAt: "lookup"
    })

    const upload = Effect.fn("ComfyUploads.upload")(function* (bytes: Uint8Array, options?: UploadOptions) {
      const hash = yield* digestHex(Digest.sha256, bytes)
      const extension = Option.orElse(imageExtension(bytes), () =>
        Option.flatMap(Option.fromUndefinedOr(options?.filename), (filename) => extensionOf(filename))
      )
      const filename = Option.match(extension, { onNone: () => hash, onSome: (found) => `${hash}.${found}` })
      const subfolder = options?.subfolder ?? ""
      const key = filePath({ filename, subfolder, type: "input" })
      const kept = yield* keptNow(key)
      if (Option.isSome(kept)) {
        return kept.value.ref
      }
      return yield* Effect.provideService(Cache.get(inFlight, key), Pending, { bytes, filename, subfolder })
    })

    // Forgets the uploads kept under these paths, or answered with them.
    const forget = (paths: ReadonlyArray<string>) =>
      Effect.flatMap(Cache.entries(uploaded), (entries) =>
        Effect.forEach(
          Array.filter(
            Array.fromIterable(entries),
            ([key, entry]) => Array.contains(paths, key) || Array.contains(paths, filePath(entry.ref))
          ),
          ([key]) => Cache.invalidate(uploaded, key),
          { discard: true }
        )
      )

    const retryStale = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.catchIf(
        effect,
        (error) => Array.isReadonlyArrayNonEmpty(staleFiles(error)),
        (error) => {
          const files = staleFiles(error)
          return forget(files).pipe(
            Effect.andThen(
              Effect.logDebug("ComfyUI lost files ComfyUploads uploaded; running again to upload them").pipe(
                Effect.annotateLogs({ files })
              )
            ),
            Effect.andThen(effect)
          )
        }
      ).pipe(Effect.withSpan("ComfyUploads.retryStale"))

    return ComfyUploads.of({
      upload,
      evict: (ref) => forget([filePath(ref)]),
      clear: Cache.invalidateAll(uploaded),
      retryStale
    })
  })
).pipe(Layer.provide(Digest.layerWebCrypto))

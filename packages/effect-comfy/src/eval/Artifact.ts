/**
 * Pictures and other files an eval makes, kept by the hash of their bytes.
 *
 * A step's result, a case and a report hold an `Artifact`, which is a few
 * dozen bytes, and `Artifacts` holds the bytes. ComfyUI's own output folder is
 * not relied on, because people empty it.
 *
 * @since 0.0.5
 */
import { Context, Effect, Layer, Schema, SchemaGetter } from "effect"
import { Decision } from "effect/ai"
import { Digest } from "effect/crypto"
import { Base64 } from "effect/encoding"
import { KeyValueStore } from "effect/persistence"
import { StoreError } from "./EvalError.ts"

/**
 * A file that `Artifacts` keeps: the SHA-256 of its bytes in lowercase hex,
 * its media type, such as `image/png`, and its size in bytes.
 *
 * @since 0.0.5
 * @category models
 */
export class Artifact extends Schema.Class<Artifact, { readonly brand: unique symbol }>("effect-comfy/eval/Artifact")({
  hash: Schema.String,
  mediaType: Schema.String,
  size: Schema.Int
}) {}

/**
 * The bytes behind each `Artifact`.
 *
 * - `put` keeps a file and gives its `Artifact`. It writes the bytes even when
 *   it has them, so that a file cut short by a run that was stopped is made
 *   whole by the next.
 * - `get` reads one back, and fails when it is gone or not of its size.
 *
 * @since 0.0.5
 * @category services
 */
export class Artifacts extends Context.Service<
  Artifacts,
  {
    readonly put: (bytes: Uint8Array, mediaType: string) => Effect.Effect<Artifact, StoreError>
    readonly get: (artifact: Artifact) => Effect.Effect<Uint8Array, StoreError>
  }
>()("effect-comfy/eval/Artifacts") {}

/**
 * `Artifacts` in the provided `KeyValueStore`, under keys that start with
 * `artifact-`.
 *
 * @since 0.0.5
 * @category layers
 */
export const layer: Layer.Layer<Artifacts, never, KeyValueStore.KeyValueStore> = Layer.effect(
  Artifacts,
  Effect.gen(function* () {
    const store = KeyValueStore.prefix(yield* KeyValueStore.KeyValueStore, "artifact-")
    const { digestHex } = yield* Digest.Digest
    return Artifacts.of({
      put: Effect.fnUntraced(function* (bytes, mediaType) {
        const hash = yield* digestHex(Digest.sha256, bytes)
        yield* Effect.mapError(
          store.set(hash, bytes),
          (cause) => new StoreError({ message: `Artifact ${hash} could not be kept`, cause })
        )
        return new Artifact({ hash, mediaType, size: bytes.length })
      }),
      get: Effect.fnUntraced(function* ({ hash, size }) {
        const bytes = yield* Effect.mapError(
          store.getUint8Array(hash),
          (cause) => new StoreError({ message: `Artifact ${hash} could not be read`, cause })
        )
        if (bytes === undefined) {
          return yield* new StoreError({ message: `Artifact ${hash} is not in the store` })
        }
        if (bytes.length !== size) {
          return yield* new StoreError({
            message: `Artifact ${hash} was cut short: it has ${bytes.length} of its ${size} bytes`
          })
        }
        return bytes
      })
    })
  })
).pipe(Layer.provide(Digest.layerWebCrypto))

/**
 * Keeps a file in the provided `Artifacts`, such as a photo a case starts
 * from.
 *
 * @since 0.0.5
 * @category utils
 */
export const put = (bytes: Uint8Array, mediaType: string): Effect.Effect<Artifact, StoreError, Artifacts> =>
  Artifacts.use((artifacts) => artifacts.put(bytes, mediaType))

/**
 * Reads a file back from the provided `Artifacts`.
 *
 * @since 0.0.5
 * @category utils
 */
export const get = (artifact: Artifact): Effect.Effect<Uint8Array, StoreError, Artifacts> =>
  Artifacts.use((artifacts) => artifacts.get(artifact))

/**
 * A picture in the `input` of a `Decision`, given as an `Artifact`: what
 * `Decision.Image` is for bytes at hand. The model that answers is sent the
 * bytes. A step's key holds the hash instead, so a grade that was kept is
 * found without reading the picture.
 *
 * It only encodes, since a picture is sent to a judge and never comes back. A
 * picture that is not in the store is a defect, so it ends the eval rather
 * than count against the version that made it.
 *
 * @since 0.0.5
 * @category schemas
 */
export const Image: Schema.Codec<Artifact, Decision.ImageEncoded, never, Artifacts> = Schema.Struct({
  [Decision.ImageKey]: Schema.Struct({ mediaType: Schema.String, base64: Schema.String })
}).pipe(
  Schema.decodeTo(Schema.toType(Artifact), {
    decode: SchemaGetter.forbidden(() => "A picture sent to a judge is not read back"),
    encode: SchemaGetter.transformEffect((artifact: Artifact) =>
      Effect.map(Effect.orDie(get(artifact)), (bytes) => ({
        [Decision.ImageKey]: { mediaType: artifact.mediaType, base64: Base64.encode(bytes) }
      }))
    )
  })
)

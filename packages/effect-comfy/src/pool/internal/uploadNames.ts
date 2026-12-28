/**
 * Under `storage: "local"`, keeps the name of an upload to one file in the
 * whole pool. Each ComfyUI renames an upload that would hide another file of
 * its own (`photo (1).png`), but does not see the files of the other backends,
 * where a run that loads the upload may be sent, and the upload copied under
 * its name. A number is free on one backend and taken on the next, so the pool
 * puts the hash of the bytes into the name instead, which nobody needs to be
 * asked about.
 */
import { Effect, Layer, Option, Predicate, String } from "effect"
import { Digest } from "effect/crypto"
import type { ImageRef } from "../../ComfySchema.ts"
import { splitName, type Uploading } from "../../internal/files.ts"
import { secureRandom } from "../../internal/random.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { internalsOf } from "./backendInternals.ts"
import { copyKey, fileKey, type Scatter } from "./scatter.ts"
import { canonicalRef } from "./uploads.ts"

/** Sends an upload to one backend. */
export type SendUpload<U extends Uploading, E> = (uploading: U) => Effect.Effect<ImageRef, E>

// A name before its extension, as Python's `os.path.splitext` cuts it.
const nameParts = /^(\.*[^.].*?)(\.[^.]*)?$/su

const named = (filename: string, suffix: string): string =>
  Option.match(String.match(filename, nameParts), {
    onNone: () => `${filename}-${suffix}`,
    onSome: ([, stem = "", extension = ""]) => `${stem}-${suffix}${extension}`
  })

// ComfyUI stores a mask as the picture it is of with the mask in it, so equal masks are not one file.
const suffixOf = (uploading: Uploading): Effect.Effect<string> =>
  Predicate.hasProperty(uploading, "originalRef")
    ? Effect.flatMap(secureRandom, (random) => random.uuidV4())
    : Effect.scoped(
        Effect.flatMap(Layer.build(Digest.layerWebCrypto), (digest) =>
          Effect.provide(
            Digest.Digest.use(({ digestHex }) => digestHex(Digest.sha256, uploading.image)),
            digest
          )
        )
      ).pipe(Effect.map((hash) => String.slice(hash, 0, 16)))

/** The file an upload asks to be stored as. */
export const requestedFile = ({
  filename,
  subfolder = "",
  type = "input"
}: Pick<Uploading, "filename" | "subfolder" | "type">): ImageRef => canonicalRef({ filename, subfolder, type })

/**
 * Whether an upload may not take the name of another file: one into the input
 * folder, without `overwrite`. Output and temp files are told apart by their
 * `backend` instead, as each backend's own are.
 */
export const keepsNames = (uploading: Pick<Uploading, "overwrite" | "type">): boolean =>
  uploading.overwrite !== true && (uploading.type ?? "input") === "input"

export const makeUploader = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory,
  { heldUnder }: Scatter
) => {
  // Sends the upload while no copy of a file of that name is written to `id`:
  // a copy of the file it replaces, landing after it, would replace it back.
  const send = <E>(id: BackendId, file: ImageRef, upload: Effect.Effect<ImageRef, E>): Effect.Effect<ImageRef, E> =>
    Effect.scoped(Effect.andThen(internalsOf(backends).copyGate(copyKey(file, id)), upload))

  const storeApart = Effect.fnUntraced(function* <U extends Uploading, E>(
    id: BackendId,
    uploading: U,
    upload: SendUpload<U, E>
  ): Effect.fn.Return<ImageRef, E> {
    const file = requestedFile(uploading)
    const store = (filename: string) => send(id, { ...file, filename }, upload({ ...uploading, filename }))
    const apart = Effect.flatMap(suffixOf(uploading), (suffix) => store(named(file.filename, suffix)))
    // A pool of one has the name that ComfyUI gives.
    const isAlone = (yield* backends.ids).length < 2
    const held = isAlone ? Option.none() : yield* heldUnder(file, uploading.image)
    const isApart = Option.contains(held, "another")
    const first = yield* isApart ? apart : store(file.filename)
    // ComfyUI numbered it after a file of its own that it was not asked about, and the number may be taken elsewhere.
    const uploaded = isAlone || isApart || first.filename === file.filename ? first : yield* apart
    // What is on record under the name has the same bytes, unless no backend has it any more, which a pool of one doesn't ask.
    const isGone = isAlone || (Option.isNone(held) && uploaded.filename === file.filename)
    const known = isGone ? Option.none() : yield* directory.getArtifact(uploaded)
    yield* Option.isSome(known)
      ? directory.recordCopy(uploaded, known.value.version, id)
      : directory.recordArtifact(uploaded, id, { replaces: false })
    return uploaded
  })

  /**
   * Stores an upload on `id` and records it. Without `overwrite`, it gets a
   * name that no other file has on any backend the pool knows of: its own, or
   * one made from its bytes when that is another file's. One upload of a name
   * is stored at a time.
   */
  return <U extends Uploading, E>(id: BackendId, asked: U, upload: SendUpload<U, E>): Effect.Effect<ImageRef, E> => {
    const uploading = splitName(asked)
    const file = requestedFile(uploading)
    const stored = keepsNames(uploading)
      ? storeApart(id, uploading, upload)
      : Effect.tap(send(id, file, upload(uploading)), (uploaded) =>
          directory.recordArtifact(uploaded, id, { replaces: uploading.overwrite === true })
        )
    return file.type === "input"
      ? Effect.scoped(Effect.andThen(internalsOf(backends).copyGate(`names\0${fileKey(file)}`), stored))
      : stored
  }
}

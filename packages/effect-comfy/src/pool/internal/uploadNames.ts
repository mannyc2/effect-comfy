/**
 * Under `storage: "local"`, keeps the name of an upload to one file in the
 * whole pool. Each ComfyUI renames an upload that would hide another file of
 * its own (`photo (1).png`), but does not see the files of the other backends,
 * where a run that loads the upload may be sent, and the upload copied under
 * its name.
 */
import { Array, Effect, Option, Stream, String } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { ImageRef } from "../../ComfySchema.ts"
import { splitName, type Uploading } from "../../internal/files.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { internalsOf } from "./backendInternals.ts"
import { copyKey } from "./replicate.ts"
import { withGuardedRead } from "./scatter.ts"
import { canonicalRef } from "./uploads.ts"

/** Sends an upload to one backend. */
export type SendUpload<U extends Uploading, E> = (uploading: U) => Effect.Effect<ImageRef, E>

// A name before its extension, as Python's `os.path.splitext` cuts it, and
// the numbers ComfyUI put there.
const nameParts = /^(\.*[^.].*?)((?: \(\d+\))*)(\.[^.]*)?$/su

const numbered = (filename: string, n: number): string =>
  Option.match(String.match(filename, nameParts), {
    onNone: () => `${filename} (${n})`,
    onSome: ([, stem = "", numbers = "", extension = ""]) => `${stem}${numbers} (${n})${extension}`
  })

// One name for a file and all that ComfyUI may store it under instead.
const family = (file: ImageRef): string =>
  Option.match(String.match(file.filename, nameParts), {
    onNone: () => `${file.subfolder}\0${file.filename}`,
    onSome: ([, stem = "", , extension = ""]) => `${file.subfolder}\0${stem}${extension}`
  })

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
  directory: PromptDirectory["Service"],
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>
) => {
  /** The backends in the pool known to have `file`. */
  const holdersOf = (file: ImageRef): Effect.Effect<ReadonlyArray<BackendId>> =>
    Effect.flatMap(directory.locateArtifact(file), (ids) => Effect.filter(ids, (id) => backends.has(id)))

  // Sends the upload while no copy of a file of that name is written to `id`:
  // a copy of the file it replaces, landing after it, would replace it back.
  const send = <E>(id: BackendId, file: ImageRef, upload: Effect.Effect<ImageRef, E>): Effect.Effect<ImageRef, E> =>
    Effect.scoped(Effect.andThen(internalsOf(backends).copyGate(copyKey(file, id)), upload))

  // Whether `file` on `holder` is these bytes, read up to the first that
  // differ. No, when it cannot be read.
  const isSame = (holder: BackendId, file: ImageRef, bytes: Uint8Array): Effect.Effect<boolean> =>
    withGuardedRead(backends, breaker, holder, (handle) =>
      handle.procedures.GetImageStream(file).pipe(
        Stream.mapAccum(
          () => 0,
          (start, chunk) => {
            const end = start + chunk.length
            const same = end <= bytes.length && chunk.every((byte, index) => byte === bytes[start + index])
            return [end, [{ end, same }]] as const
          }
        ),
        Stream.takeUntil(({ same }) => !same),
        Stream.runLast
      )
    ).pipe(
      Effect.map((last) =>
        Option.match(last, {
          onNone: () => bytes.length === 0,
          onSome: ({ end, same }) => same && end === bytes.length
        })
      ),
      Effect.orElseSucceed(() => false)
    )

  // The first free name after `file`'s, from ` (n)` on.
  const freeName = Effect.fnUntraced(function* (file: ImageRef, from: number) {
    let n = from
    while (Array.isReadonlyArrayNonEmpty(yield* holdersOf({ ...file, filename: numbered(file.filename, n) }))) {
      n += 1
    }
    return n
  })

  const storeApart = Effect.fnUntraced(function* <U extends Uploading, E>(
    id: BackendId,
    uploading: U,
    upload: SendUpload<U, E>
  ): Effect.fn.Return<ImageRef, E> {
    const file = requestedFile(uploading)
    const known = yield* directory.getArtifact(file)
    const holders = yield* holdersOf(file)
    const elsewhere = Array.isReadonlyArrayNonEmpty(holders) && !Array.contains(holders, id)
    const same = elsewhere && (yield* isSame(holders[0], file, uploading.image))
    let n = elsewhere && !same ? yield* freeName(file, 1) : 0
    while (true) {
      const filename = n === 0 ? file.filename : numbered(file.filename, n)
      const uploaded = yield* send(id, { ...file, filename }, upload({ ...uploading, filename }))
      if (same && Option.isSome(known) && uploaded.filename === file.filename) {
        yield* directory.recordCopy(file, known.value.version, id)
        return uploaded
      }
      const others = yield* holdersOf(uploaded)
      if (Array.isReadonlyArrayEmpty(others) || Array.contains(others, id)) {
        yield* directory.recordArtifact(uploaded, id)
        return uploaded
      }
      n = yield* freeName(file, n + 1)
    }
  })

  /**
   * Stores an upload on `id` and records it. Without `overwrite`, it gets a
   * name that no other file has on any backend the pool knows of, numbered as
   * ComfyUI numbers one: the bytes the pool has under the name already keep it.
   * One upload of a name is stored at a time.
   */
  const store = <U extends Uploading, E>(
    id: BackendId,
    asked: U,
    upload: SendUpload<U, E>
  ): Effect.Effect<ImageRef, E> => {
    const uploading = splitName(asked)
    const file = requestedFile(uploading)
    const stored = keepsNames(uploading)
      ? storeApart(id, uploading, upload)
      : Effect.tap(send(id, file, upload(uploading)), (uploaded) => directory.recordArtifact(uploaded, id))
    return file.type === "input"
      ? Effect.scoped(Effect.andThen(internalsOf(backends).copyGate(`names\0${family(file)}`), stored))
      : stored
  }

  return { holdersOf, store }
}

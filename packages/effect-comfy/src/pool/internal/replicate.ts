/**
 * Under `storage: "local"`, copies the uploads a write loads to the backend
 * that runs it, from a backend that holds them, before the write is queued.
 */
import { Array, Effect, Option } from "effect"
import type { ImageRef } from "../../ComfySchema.ts"
import { errorStatus } from "../../internal/http.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { UploadNotCopied } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { copyKey, readFile, type Scatter } from "./scatter.ts"
import { internalsOf } from "./backendInternals.ts"

/** How many files one write copies at a time. */
export const COPY_CONCURRENCY = 4

/** An upload that a write loads, and the backends that have it. */
export interface Upload {
  readonly file: ImageRef
  readonly holders: ReadonlyArray<BackendId>
}

/**
 * Copies each of `uploads` (input-folder files, their subfolders written one
 * way) that `target` lacks from the first backend still in the pool that has
 * it: one the directory records, or else one of `holders`. It is written under
 * the same subfolder and name, and `target` is recorded as holding it too, when
 * there is a record. It replaces what `target` has under that name only when the
 * upload was to replace any file of its name (`ArtifactRecord.replaces`), and
 * fails otherwise when that is another file: one the pool never saw, since the
 * backend was out of use when it asked. A file no backend in the pool
 * holds is left alone: ComfyUI reports it missing. Two calls that need one file
 * on one backend copy it once: the second waits for the first and finds it
 * there. A copy waits for an upload of the file to `target` too, and one made
 * while the file was uploaded anew elsewhere is not recorded, so the next write
 * that needs it copies the new file.
 */
export const makeCopier = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory,
  { isSame, withGuardedRead }: Scatter
) => {
  const holds = (file: ImageRef, to: BackendId): Effect.Effect<boolean> =>
    Effect.map(directory.locateArtifact(file), (holders) => Array.contains(holders, to))

  const copy = ({ file, holders: asked }: Upload, target: BackendHandle): Effect.Effect<void, UploadNotCopied> =>
    Effect.scoped(
      Effect.gen(function* () {
        const to = target.id
        yield* Effect.asVoid(internalsOf(backends).copyGate(copyKey(file, to), holds(file, to)))
        const record = Option.getOrUndefined(yield* directory.getArtifact(file))
        const holders = record?.holders ?? asked
        const sources = yield* Effect.filter(holders, (id) => backends.has(id))
        if (Array.contains(holders, to) || !Array.isReadonlyArrayNonEmpty(sources)) {
          return
        }
        const read = yield* Effect.firstSuccessOf(
          Array.map(sources, (from) =>
            Effect.mapBoth(
              withGuardedRead(from, (handle) => readFile(handle, file)),
              {
                onSuccess: (bytes) => ({ from, bytes }),
                onFailure: (cause) => new UploadNotCopied({ file, from, to, step: "download", cause })
              }
            )
          )
        )
        const overwrite = record?.replaces === true
        // One that has another file of the name would be sent the copy again by
        // each write that comes here, so it is asked first, and sent it if it can't say.
        const isTaken = !overwrite && !(yield* Effect.orElseSucceed(isSame(to, file, read.bytes), () => true))
        const stored = isTaken
          ? Effect.fail(
              errorStatus(409, "ComfyUI has another file of that name. Uploaded with overwrite, it replaces that one")
            )
          : target.procedures.UploadImage({
              image: read.bytes,
              filename: file.filename,
              subfolder: file.subfolder,
              type: file.type,
              overwrite
            })
        yield* stored.pipe(
          // ComfyUI keeps a file of its own and gives the copy another name,
          // so the write would load the wrong one.
          Effect.filterOrFail(
            ({ filename }) => filename === file.filename,
            ({ filename }) =>
              errorStatus(
                409,
                `ComfyUI stored it as ${filename}, to keep a file of its own. Uploaded with overwrite, it replaces that one`
              )
          ),
          Effect.mapError((cause) => new UploadNotCopied({ file, from: read.from, to, step: "upload", cause }))
        )
        yield* record === undefined ? Effect.void : directory.recordCopy(file, record.version, to)
        yield* Effect.logDebug("Copied an upload to the backend that runs the write").pipe(
          Effect.annotateLogs({ from: read.from, to })
        )
      })
    )

  return (uploads: ReadonlyArray<Upload>, target: BackendHandle): Effect.Effect<void, UploadNotCopied> =>
    Effect.forEach(uploads, (upload) => copy(upload, target), { concurrency: COPY_CONCURRENCY, discard: true })
}

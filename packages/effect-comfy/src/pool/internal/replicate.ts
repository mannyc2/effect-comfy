/**
 * Under `storage: "local"`, copies the uploads a write loads to the backend
 * that runs it, from a backend that holds them, before the write is queued.
 */
import { Array, Effect, Option } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { ImageRef } from "../../ComfySchema.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { UploadNotCopied } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { withGuardedBackend } from "./scatter.ts"
import { internalsOf } from "./backendInternals.ts"

/** How many files one write copies at a time. */
export const COPY_CONCURRENCY = 4

/**
 * One file on one backend, as `BackendInternals.copyGate` keys what writes it
 * there: a copy, or an upload through the pool.
 */
export const copyKey = (file: ImageRef, to: BackendId): string =>
  `${file.type}\0${file.subfolder}\0${file.filename}\0${to}`

/**
 * Copies each of `files` (input-folder files, their subfolders written one
 * way) that `target` lacks from the first backend still in the pool that
 * the directory records as holding it, writing it under the same subfolder
 * and name (`overwrite`: the pool's record names the file a write means),
 * then records `target` as holding it too. A file no backend in the pool
 * holds is left alone: ComfyUI reports it missing, as it would a file the
 * pool never saw. Two calls that need one file on one backend copy it once:
 * the second waits for the first and finds it there. A copy waits for an
 * upload of the file to `target` too, and one made while the file was uploaded
 * anew elsewhere is not recorded, so the next write that needs it copies the
 * new file.
 */
export const makeCopier = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>
) => {
  const holds = (file: ImageRef, to: BackendId): Effect.Effect<boolean> =>
    Effect.map(directory.locateArtifact(file), (holders) => Array.contains(holders, to))

  const copy = (file: ImageRef, target: BackendHandle): Effect.Effect<void, UploadNotCopied> =>
    Effect.scoped(
      Effect.gen(function* () {
        const to = target.id
        yield* Effect.asVoid(internalsOf(backends).copyGate(copyKey(file, to), holds(file, to)))
        const found = yield* directory.getArtifact(file)
        if (Option.isNone(found) || Array.contains(found.value.holders, to)) {
          return
        }
        const { holders, version } = found.value
        const sources = yield* Effect.filter(holders, (id) => backends.has(id))
        if (!Array.isReadonlyArrayNonEmpty(sources)) {
          return
        }
        const read = yield* Effect.firstSuccessOf(
          Array.map(sources, (from) =>
            Effect.mapBoth(
              withGuardedBackend(backends, breaker, from, (handle) => handle.procedures.GetImage(file)),
              {
                onSuccess: (bytes) => ({ from, bytes }),
                onFailure: (cause) => new UploadNotCopied({ file, from, to, step: "download", cause })
              }
            )
          )
        )
        yield* target.procedures
          .UploadImage({
            image: read.bytes,
            filename: file.filename,
            subfolder: file.subfolder,
            type: file.type,
            overwrite: true
          })
          .pipe(Effect.mapError((cause) => new UploadNotCopied({ file, from: read.from, to, step: "upload", cause })))
        yield* directory.recordCopy(file, version, to)
        yield* Effect.logDebug("Copied an upload to the backend that runs the write").pipe(
          Effect.annotateLogs({ from: read.from, to })
        )
      })
    )

  return (files: ReadonlyArray<ImageRef>, target: BackendHandle): Effect.Effect<void, UploadNotCopied> =>
    Effect.forEach(files, (file) => copy(file, target), { concurrency: COPY_CONCURRENCY, discard: true })
}

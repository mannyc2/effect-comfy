/** Writes a file ComfyUI sends to a local path as it arrives. */
import { Effect, FileSystem, Option, Path, Sink, Stream } from "effect"

/**
 * Writes `download` to `out`, making its folder, so a video is never held in
 * memory whole. `out` is only replaced once the whole stream finishes, via a
 * sibling temp file, so a missing file or a download that breaks off midway
 * leaves any existing file at `out` intact and cleans up the partial temp file.
 */
export const writeDownload = Effect.fnUntraced(function* <E, R>(
  download: Stream.Stream<Uint8Array, E, R>,
  out: string
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const [first, rest] = yield* Stream.peel(download, Sink.take(1))
  const dir = path.dirname(out)
  if (dir !== "" && dir !== ".") {
    yield* fs.makeDirectory(dir, { recursive: true })
  }
  // If `out` already exists, verify it is a writable non-directory before
  // streaming: `rename` onto a read-only file succeeds on POSIX when the
  // parent directory is writable, and opening a directory surfaces `EISDIR`.
  const existing = yield* Effect.option(fs.stat(out))
  if (Option.isSome(existing)) {
    if (existing.value.type === "Directory") {
      yield* fs.open(out, { flag: "w" })
    }
    yield* fs.access(out, { writable: true })
  }
  const staging = yield* fs.makeTempDirectoryScoped({
    directory: dir === "" ? "." : dir,
    prefix: ".comfy-download-"
  })
  const tmp = path.join(staging, "part")
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(tmp, { flag: "w" })
      yield* Stream.runForEach(Stream.concat(Stream.fromIterable(first), rest), (bytes) => file.writeAll(bytes))
    })
  )
  yield* fs.rename(tmp, out)
}, Effect.scoped)

/** Writes a file ComfyUI sends to a local path as it arrives. */
import { Effect, FileSystem, Option, Path, Sink, Stream } from "effect"
import { aboutFile } from "./unusable.ts"

/**
 * Writes `download` to `out`, making its folder, so a video is never held in
 * memory whole. Nothing is opened until the first bytes are there, so a
 * missing file leaves `out` as it was, and a download that breaks off leaves
 * no new file behind.
 *
 * A file already at `out` is only written once the whole download is there, so
 * one that breaks off leaves it as it was. It is written in place rather than
 * replaced: it keeps its permissions and owner, and a link to it stays one.
 */
export const writeDownload = Effect.fnUntraced(
  function* <E, R>(download: Stream.Stream<Uint8Array, E, R>, out: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const [first, rest] = yield* Stream.peel(download, Sink.take(1))
    const bytes = Stream.concat(Stream.fromIterable(first), rest)
    const dir = path.dirname(out)
    if (dir !== "" && dir !== ".") {
      yield* fs.makeDirectory(dir, { recursive: true })
    }

    // `stat` follows links, so one that points nowhere is nothing.
    const existing = yield* Effect.option(fs.stat(out))
    if (Option.isNone(existing)) {
      // Opened on its own: what cannot be opened is not this download's to remove.
      const file = yield* fs.open(out, { flag: "w" })
      return yield* Stream.runForEach(bytes, (chunk) => file.writeAll(chunk)).pipe(
        Effect.onError(() => Effect.ignore(Effect.flatMap(fs.realPath(out), (made) => fs.remove(made))))
      )
    }
    if (existing.value.type !== "File") {
      // A device or a pipe (`/dev/null`) holds nothing to keep, and a folder
      // fails to open.
      return yield* Stream.run(bytes, fs.sink(out))
    }

    yield* fs.access(out, { writable: true })
    // Beside the file, where there is as much room as for the file itself; in
    // the system's own temp folder when its folder is read-only.
    const beside = path.dirname(yield* fs.realPath(out))
    const staging = yield* fs
      .makeTempDirectoryScoped({ directory: beside, prefix: ".comfy-download-" })
      .pipe(Effect.catch(() => fs.makeTempDirectoryScoped({ prefix: "comfy-download-" })))
    const whole = path.join(staging, "part")
    yield* Stream.run(bytes, fs.sink(whole))
    return yield* Effect.uninterruptible(Stream.run(fs.stream(whole), fs.sink(out)))
  },
  Effect.scoped,
  (self, _, out) => aboutFile(out)(self)
)

/** Writes a file ComfyUI sends to a local path as it arrives. */
import { Effect, FileSystem, Path, Sink, Stream } from "effect"

/**
 * Writes `download` to `out`, making its folder, so a video is never held in
 * memory whole. `out` is opened only once ComfyUI answered with the first
 * bytes, so a missing file leaves it as it was; a download that breaks off
 * removes what it wrote.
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
  // Opened on its own: what is at `out` and cannot be opened was there before.
  const file = yield* fs.open(out, { flag: "w" })
  yield* Stream.runForEach(Stream.concat(Stream.fromIterable(first), rest), (bytes) => file.writeAll(bytes)).pipe(
    Effect.onError(() => Effect.ignore(fs.remove(out)))
  )
}, Effect.scoped)

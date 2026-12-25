/** What a page can show of a file that a run made: the picture itself, or a frame of a video. */
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { asked } from "../app/asked.ts"

/** What a browser can show, by the end of a file's name. */
const types: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  wav: "audio/wav"
}

/** The type of a file that a run made. A browser downloads any other than these: opened, it would be a page of this site. */
export const typeOf = (name: string): string =>
  Option.getOrElse(
    Option.flatMap(Array.last(String.split(String.toLowerCase(name), ".")), (end) => Record.get(types, end)),
    () => "application/octet-stream"
  )

class NoFrame extends Schema.TaggedError<NoFrame, { readonly brand: unique symbol }>()("NoFrame", {}) {}

/** Waits for an event of a video, unless the browser can't read it. */
const until = (video: HTMLVideoElement, event: "loadeddata" | "seeked") =>
  Effect.callback<void, NoFrame>((resume) => {
    const quiet = new AbortController()
    const { signal } = quiet
    video.addEventListener(event, () => resume(Effect.void), { signal, once: true })
    video.addEventListener("error", () => resume(Effect.fail(new NoFrame())), { signal, once: true })
    return Effect.sync(() => quiet.abort())
  })

/** Not the first frame, which is often black, or the picture that the video was made from. */
const frameOf = Effect.fnUntraced(function* (href: string) {
  const video = document.createElement("video")
  video.muted = true
  video.playsInline = true
  yield* Effect.all([until(video, "loadeddata"), Effect.sync(() => (video.src = href))], { concurrency: 2 })
  yield* Effect.all(
    [until(video, "seeked"), Effect.sync(() => (video.currentTime = Math.min(video.duration * 0.4, 30)))],
    { concurrency: 2 }
  )
  const sheet = new OffscreenCanvas(video.videoWidth, video.videoHeight)
  sheet.getContext("2d")?.drawImage(video, 0, 0)
  return yield* asked(() => sheet.convertToBlob({ type: "image/jpeg", quality: 0.92 }))
})

/** Something to show of a file at this address, unless there is nothing to see in it. */
export const pictureOf = (name: string, bytes: Blob, href: string): Effect.Effect<Option.Option<Blob>> =>
  String.startsWith(typeOf(name), "image/")
    ? Effect.succeedSome(bytes)
    : String.startsWith(typeOf(name), "video/")
      ? Effect.option(Effect.timeout(frameOf(href), "10 seconds"))
      : Effect.succeedNone

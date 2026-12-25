/** The picture that a workflow came with: how large it is, and a small copy of it. */
import { Effect, Option } from "effect"
import { Base64 } from "effect/encoding"
import { asked } from "../app/asked.ts"

/** The size of a PNG, which is the first thing in it. */
export const sizeIn = (bytes: Uint8Array): Option.Option<{ readonly width: number; readonly height: number }> => {
  if (bytes.length < 24) {
    return Option.none()
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const [width, height] = [view.getUint32(16), view.getUint32(20)]
  return width > 0 && height > 0 ? Option.some({ width, height }) : Option.none()
}

const longest = 320

/** A small copy as a data address. A browser can lack what it takes to make one. */
export const thumbnail = (bytes: Uint8Array): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function* () {
    const picture = yield* Effect.acquireRelease(
      asked(() => createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }))),
      (each) => Effect.sync(() => each.close())
    )
    const scale = Math.min(1, longest / Math.max(picture.width, picture.height))
    const [width, height] = [Math.round(picture.width * scale), Math.round(picture.height * scale)]
    const sheet = new OffscreenCanvas(width, height)
    const blob = yield* asked(() => {
      sheet.getContext("2d")?.drawImage(picture, 0, 0, width, height)
      return sheet.convertToBlob({ type: "image/webp", quality: 0.8 })
    })
    const small = new Uint8Array(yield* asked(() => blob.arrayBuffer()))
    return `data:${blob.type};base64,${Base64.encode(small)}`
  }).pipe(Effect.scoped, Effect.option)

/**
 * As much of PNG as the fake ComfyUI needs to do what ComfyUI does with
 * Pillow on `GET /view?channel=` and `POST /upload/mask`: read an 8-bit PNG
 * (grayscale or RGB, either with alpha) without interlacing into its samples,
 * and write samples back as a PNG that keeps the text chunks of the file they
 * came from. A palette, 16-bit samples or interlacing it does not read, nor
 * any other format; Pillow does, so for those the fake answers as ComfyUI
 * answers a file that is not an image.
 */
import { Array, Bytes, Effect, Option, Ref, Result } from "effect"
import { chunksOf, deflate, inflate, pngChunk, signature, unfiltered } from "../../internal/png.ts"

/** Pillow's name for what each pixel holds. */
export type Mode = "L" | "LA" | "RGB" | "RGBA"

/** A decoded image: `samples` holds, row by row, the mode's channels for each pixel. */
export interface Image {
  readonly width: number
  readonly height: number
  readonly mode: Mode
  readonly samples: Uint8Array
  /** The file's `tEXt`, `zTXt` and `iTXt` chunks, type and data, in order. */
  readonly text: ReadonlyArray<readonly [type: string, data: Uint8Array]>
}

const channels: Readonly<Record<Mode, number>> = { L: 1, LA: 2, RGB: 3, RGBA: 4 }

// The PNG color type of each mode.
const colorTypes: Readonly<Record<Mode, number>> = { L: 0, RGB: 2, LA: 4, RGBA: 6 }

const modes: ReadonlyArray<Mode> = ["L", "LA", "RGB", "RGBA"]

const textTypes = ["tEXt", "zTXt", "iTXt"]

// The most pixels the fake decodes, so that a small file cannot fill memory.
const MAX_PIXELS = 4096 * 4096

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/** Reads `bytes` as an 8-bit PNG without a palette or interlacing; none for anything else. */
export const decode = Effect.fnUntraced(function* (bytes: Uint8Array): Effect.fn.Return<Option.Option<Image>> {
  const chunks = yield* Effect.option(chunksOf(bytes))
  const header = Option.flatMap(chunks, (all) => Array.findFirst(all, (chunk) => chunk.type === "IHDR"))
  if (Option.isNone(chunks) || Option.isNone(header) || header.value.data.length < 13) {
    return Option.none()
  }
  const ihdr = viewOf(header.value.data)
  const width = ihdr.getUint32(0)
  const height = ihdr.getUint32(4)
  const colorType = ihdr.getUint8(9)
  const mode = Array.findFirst(modes, (candidate) => colorTypes[candidate] === colorType)
  // Bit depth 8, the one compression and filter method, no interlacing.
  const plain = ihdr.getUint8(8) === 8 && ihdr.getUint8(10) === 0 && ihdr.getUint8(11) === 0 && ihdr.getUint8(12) === 0
  if (!plain || Option.isNone(mode) || width === 0 || height === 0 || width * height > MAX_PIXELS) {
    return Option.none()
  }
  const bpp = channels[mode.value]
  const compressed = Bytes.concat(
    Array.filterMap(chunks.value, (chunk) => (chunk.type === "IDAT" ? Result.succeed(chunk.data) : Result.failVoid))
  )
  const room = yield* Ref.make(height * (width * bpp + 1))
  const raw = yield* Effect.option(inflate(compressed, room))
  return Option.map(
    Option.flatMap(raw, (inflated) => unfiltered(inflated, { height, step: bpp, stride: width * bpp })),
    (samples): Image => ({
      width,
      height,
      mode: mode.value,
      samples,
      text: Array.filterMap(chunks.value, (chunk) =>
        Array.contains(textTypes, chunk.type) ? Result.succeed([chunk.type, chunk.data] as const) : Result.failVoid
      )
    })
  )
})

/** Writes `image` as a PNG, with its text chunks before the pixels, as Pillow writes them. */
export const encode = Effect.fnUntraced(function* (image: Image): Effect.fn.Return<Uint8Array> {
  const stride = image.width * channels[image.mode]
  // Each scanline unfiltered: filter type 0, then the samples.
  const raw = new Uint8Array(image.height * (stride + 1))
  for (let y = 0; y < image.height; y++) {
    raw.set(image.samples.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const compressed = yield* Effect.orDie(deflate(raw))
  const header = new Uint8Array(13)
  const ihdr = viewOf(header)
  ihdr.setUint32(0, image.width)
  ihdr.setUint32(4, image.height)
  ihdr.setUint8(8, 8)
  ihdr.setUint8(9, colorTypes[image.mode])
  return Bytes.concat([
    signature,
    pngChunk("IHDR", header),
    ...Array.map(image.text, ([type, data]) => pngChunk(type, data)),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0))
  ])
})

/** Pillow's `convert("RGBA")`: gray spread to red, green and blue, and opaque where there was no alpha. */
export const toRgba = (image: Image): Image => {
  const bpp = channels[image.mode]
  const input = viewOf(image.samples)
  const pixels = image.width * image.height
  const out = new Uint8Array(pixels * 4)
  const gray = image.mode === "L" || image.mode === "LA"
  const alpha = image.mode === "LA" || image.mode === "RGBA"
  for (let i = 0; i < pixels; i++) {
    const at = i * bpp
    for (let c = 0; c < 3; c++) {
      out[i * 4 + c] = input.getUint8(gray ? at : at + c)
    }
    out[i * 4 + 3] = alpha ? input.getUint8(at + bpp - 1) : 255
  }
  return { ...image, mode: "RGBA", samples: out }
}

// An image of `mode` whose pixels `pixel` makes from those of `image` in RGBA.
const remade = (
  image: Image,
  mode: "RGB" | "RGBA",
  pixel: (rgba: Uint8Array, index: number) => ReadonlyArray<number>
): Image => {
  const rgba = toRgba(image).samples
  const bpp = channels[mode]
  const pixels = image.width * image.height
  const out = new Uint8Array(pixels * bpp)
  for (let i = 0; i < pixels; i++) {
    out.set(pixel(rgba.subarray(i * 4, i * 4 + 4), i), i * bpp)
  }
  return { ...image, mode, samples: out }
}

/**
 * `GET /view?channel=rgb`: the image's red, green and blue, which Pillow
 * writes anew, with no text chunks.
 */
export const rgbChannels = (image: Image): Image => ({
  ...remade(image, "RGB", (rgba) => [...rgba.subarray(0, 3)]),
  text: []
})

/**
 * `GET /view?channel=a`: black, with the image's alpha, which only an RGBA
 * image has to ComfyUI; any other comes out opaque.
 */
export const alphaChannel = (image: Image): Image => ({
  ...remade(image, "RGBA", (rgba) => [0, 0, 0, image.mode === "RGBA" ? viewOf(rgba).getUint8(3) : 255]),
  text: []
})

/**
 * `POST /upload/mask`: the original in RGBA, with the alpha of the mask in
 * RGBA, and the original's text chunks; none when their sizes differ, where
 * Pillow's `putalpha` raises.
 */
export const withAlphaOf = (original: Image, mask: Image): Option.Option<Image> => {
  if (original.width !== mask.width || original.height !== mask.height) {
    return Option.none()
  }
  const alphas = viewOf(toRgba(mask).samples)
  return Option.some(remade(original, "RGBA", (rgba, i) => [...rgba.subarray(0, 3), alphas.getUint8(i * 4 + 3)]))
}

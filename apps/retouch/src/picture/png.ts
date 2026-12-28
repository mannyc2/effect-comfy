/**
 * PNG files as pixels and back, the same in a browser and on a server.
 *
 * A canvas could write them too, but it forgets the colour of a pixel that is
 * fully transparent, and the masks written here need both.
 *
 * @since 0.0.0
 */
import { Array, Bytes, Effect, Option, String } from "effect"
import type { Picture } from "./Picture.ts"

const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

// The bytes of a pixel for each color type that has 8 bits a channel and no palette.
const channels: ReadonlyMap<number, number> = new Map([
  [0, 1],
  [2, 3],
  [4, 2],
  [6, 4]
])

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const through = (bytes: Uint8Array, change: CompressionStream | DecompressionStream): Effect.Effect<Uint8Array> =>
  Effect.map(
    Effect.promise(() => new Response(new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(change)).arrayBuffer()),
    (buffer) => new Uint8Array(buffer)
  )

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  }
  return value
})

const crcOf = (bytes: Uint8Array) => {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

interface Chunk {
  readonly type: string
  readonly data: Uint8Array
}

const chunksOf = (file: Uint8Array): ReadonlyArray<Chunk> => {
  const view = viewOf(file)
  const chunks: Array<Chunk> = []
  for (let at = signature.length; at + 12 <= file.length;) {
    const length = view.getUint32(at)
    chunks.push({
      type: globalThis.String.fromCharCode(...file.subarray(at + 4, at + 8)),
      data: file.subarray(at + 8, at + 8 + length)
    })
    at += 12 + length
  }
  return chunks
}

// The neighbour that the "Paeth" filter takes the sample to be nearest to.
const paeth = (left: number, up: number, corner: number) => {
  const guess = left + up - corner
  const toLeft = Math.abs(guess - left)
  const toUp = Math.abs(guess - up)
  const toCorner = Math.abs(guess - corner)
  return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner
}

const none = () => 0

const guesses: ReadonlyArray<(left: number, up: number, corner: number) => number> = [
  none,
  (left) => left,
  (_, up) => up,
  (left, up) => (left + up) >> 1,
  paeth
]

const unfilter = (raw: Uint8Array, height: number, stride: number, step: number): Uint8Array => {
  const out = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1)
    const guess = Option.getOrElse(Array.get(guesses, raw[from]!), () => none)
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= step ? out[at - step]! : 0
      const up = y > 0 ? out[at - stride]! : 0
      const corner = x >= step && y > 0 ? out[at - stride - step]! : 0
      out[at] = raw[from + 1 + x]! + guess(left, up, corner)
    }
  }
  return out
}

/**
 * The pixels of a PNG with 8 bits a channel, no palette and no interlacing. None
 * for anything else.
 *
 * @since 0.0.0
 * @category pictures
 */
export const read = Effect.fnUntraced(function* (file: Uint8Array): Effect.fn.Return<Option.Option<Picture>> {
  const chunks = chunksOf(file)
  const header = Array.findFirst(chunks, ({ type }) => type === "IHDR")
  if (Option.isNone(header) || header.value.data.length < 13) {
    return Option.none()
  }
  const view = viewOf(header.value.data)
  const width = view.getUint32(0)
  const height = view.getUint32(4)
  const step = channels.get(view.getUint8(9))
  if (step === undefined || view.getUint8(8) !== 8 || view.getUint8(12) !== 0) {
    return Option.none()
  }
  const packed = Bytes.concat(
    Array.map(
      Array.filter(chunks, ({ type }) => type === "IDAT"),
      ({ data }) => data
    )
  )
  const samples = unfilter(yield* through(packed, new DecompressionStream("deflate")), height, width * step, step)
  const data = new Uint8ClampedArray(width * height * 4)
  const colored = step >= 3
  for (let i = 0; i < width * height; i++) {
    const at = i * step
    data[i * 4] = samples[at]!
    data[i * 4 + 1] = samples[colored ? at + 1 : at]!
    data[i * 4 + 2] = samples[colored ? at + 2 : at]!
    data[i * 4 + 3] = step === 4 || step === 2 ? samples[at + step - 1]! : 255
  }
  return Option.some({ width, height, data })
})

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length)
  const view = viewOf(out)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) {
    out[4 + i] = Option.getOrElse(String.charCodeAt(type, i), () => 0)
  }
  out.set(data, 8)
  view.setUint32(8 + data.length, crcOf(out.subarray(4, 8 + data.length)))
  return out
}

/**
 * A picture as a PNG, with its alpha.
 *
 * @since 0.0.0
 * @category pictures
 */
export const write = Effect.fnUntraced(function* ({ data, height, width }: Picture): Effect.fn.Return<Uint8Array> {
  const stride = width * 4
  const raw = new Uint8Array(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const to = y * (stride + 1)
    const from = y * stride
    // Each sample less the one above it, which packs a photo far better than plain samples.
    raw[to] = y === 0 ? 0 : 2
    for (let x = 0; x < stride; x++) {
      raw[to + 1 + x] = data[from + x]! - (y === 0 ? 0 : data[from + x - stride]!)
    }
  }
  const header = new Uint8Array(13)
  const view = viewOf(header)
  view.setUint32(0, width)
  view.setUint32(4, height)
  view.setUint8(8, 8)
  view.setUint8(9, 6)
  return Bytes.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", yield* through(raw, new CompressionStream("deflate"))),
    chunk("IEND", new Uint8Array(0))
  ])
})

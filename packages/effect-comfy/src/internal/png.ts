/**
 * PNG files as the chunks they are made of, and the zlib streams in those.
 */
import { Bytes, Effect, Option, Ref, Stream } from "effect"

/** How every PNG starts. */
export const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const isPng = (bytes: Uint8Array): boolean => Bytes.Equivalence(bytes.subarray(0, signature.length), signature)

// A chunk's length and type before its data, and its CRC after it.
const HEADER = 8
const CRC = 4

const latin1 = new TextDecoder("latin1")

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (const byte of bytes) {
    c ^= byte
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

/** One chunk to write: its length, type and data, and the CRC-32 of both that PNG readers check. */
export const pngChunk = (type: string, data: Uint8Array): Uint8Array => {
  const typed = Bytes.concat([new TextEncoder().encode(type), data])
  const out = new Uint8Array(HEADER + typed.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(typed, 4)
  view.setUint32(4 + typed.length, crc32(typed))
  return out
}

/** A chunk of a file: its type and data, and all of its bytes. */
export interface Chunk {
  readonly type: string
  readonly data: Uint8Array
  readonly bytes: Uint8Array
}

/** Every chunk of a file, in order, up to the IEND chunk, which is left out; or why the file cannot be read. */
export const chunksOf = Effect.fnUntraced(function* (
  bytes: Uint8Array
): Effect.fn.Return<ReadonlyArray<Chunk>, string> {
  if (!isPng(bytes)) {
    return yield* Effect.fail("This file is not a PNG")
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: Array<Chunk> = []
  let offset = signature.length
  while (offset + HEADER <= bytes.length) {
    const length = view.getUint32(offset)
    const type = latin1.decode(bytes.subarray(offset + 4, offset + HEADER))
    const start = offset + HEADER
    const end = start + length
    if (end + CRC > bytes.length) {
      return yield* Effect.fail(`The PNG's ${type} chunk runs past the end of the file`)
    }
    if (type === "IEND") {
      return chunks
    }
    chunks.push({ type, data: bytes.subarray(start, end), bytes: bytes.subarray(offset, end + CRC) })
    offset = end + CRC
  }
  return yield* Effect.fail("The PNG ends before its IEND chunk, so the file is cut short")
})

const through = (
  bytes: Uint8Array,
  transform: () => CompressionStream | DecompressionStream
): Stream.Stream<Uint8Array, "Corrupt"> =>
  Stream.fromReadableStream({
    // The standard gives what it made in `Uint8Array` chunks, which Node's
    // typings leave as `any`.
    evaluate: (): ReadableStream<Uint8Array> =>
      Stream.toReadableStream(Stream.make(bytes.slice())).pipeThrough(transform()),
    onError: () => "Corrupt" as const
  })

/**
 * What zlib compressed, which the Compression Streams standard names "deflate",
 * into the bytes that `room` has left: a small file cannot fill memory, although
 * zlib packs a run of one byte a thousand times over.
 */
export const inflate = (
  compressed: Uint8Array,
  room: Ref.Ref<number>
): Effect.Effect<Uint8Array, "Corrupt" | "TooLarge"> =>
  through(compressed, () => new DecompressionStream("deflate")).pipe(
    Stream.tap((inflated) =>
      Effect.flatMap(
        Ref.updateAndGet(room, (left) => left - inflated.length),
        (left) => (left < 0 ? Effect.fail("TooLarge" as const) : Effect.void)
      )
    ),
    Stream.mkUint8Array
  )

/** Bytes as zlib compresses them, for `inflate` to read back. */
export const deflate = (bytes: Uint8Array): Effect.Effect<Uint8Array, "Corrupt"> =>
  Stream.mkUint8Array(through(bytes, () => new CompressionStream("deflate")))

// What a row's filter took off a byte, from the byte before it, the one above it
// and the one before that.
const guessed = (filter: number, before: number, above: number, corner: number): number => {
  if (filter === 4) {
    const guess = before + above - corner
    const [a, b, c] = [Math.abs(guess - before), Math.abs(guess - above), Math.abs(guess - corner)]
    return a <= b && a <= c ? before : b <= c ? above : corner
  }
  return filter === 1 ? before : filter === 2 ? above : filter === 3 ? (before + above) >> 1 : 0
}

/**
 * The rows of a PNG, `stride` bytes each, from what its `IDAT` chunks inflate
 * to: without the filter that each row starts with and is stored by. `step` is
 * how many bytes back the pixel before is. None when there are fewer rows than
 * `height`, or one has a filter that PNG does not define.
 */
export const unfiltered = (
  stored: Uint8Array,
  { height, step, stride }: { readonly height: number; readonly step: number; readonly stride: number }
): Option.Option<Uint8Array> => {
  if (stored.length < height * (stride + 1)) {
    return Option.none()
  }
  const input = new DataView(stored.buffer, stored.byteOffset, stored.byteLength)
  const rows = new Uint8Array(height * stride)
  const output = new DataView(rows.buffer)
  for (let y = 0; y < height; y++) {
    const filter = input.getUint8(y * (stride + 1))
    if (filter > 4) {
      return Option.none()
    }
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const before = x < step ? 0 : output.getUint8(at - step)
      const above = y === 0 ? 0 : output.getUint8(at - stride)
      const corner = x < step || y === 0 ? 0 : output.getUint8(at - stride - step)
      output.setUint8(at, input.getUint8(at + y + 1) + guessed(filter, before, above, corner))
    }
  }
  return Option.some(rows)
}

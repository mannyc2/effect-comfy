/**
 * PNG files as the chunks they are made of, and the zlib streams in those.
 */
import { Bytes, Effect, Ref, Stream } from "effect"

/** How every PNG starts. */
export const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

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
  if (!Bytes.Equivalence(bytes.subarray(0, signature.length), signature)) {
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

/**
 * What zlib compressed, which the Compression Streams standard names "deflate",
 * into the bytes that `room` has left: a small file cannot fill memory, although
 * zlib packs a run of one byte a thousand times over.
 */
export const inflate = (
  compressed: Uint8Array,
  room: Ref.Ref<number>
): Effect.Effect<Uint8Array, "Corrupt" | "TooLarge"> =>
  Stream.fromReadableStream({
    // The standard gives what it inflated in `Uint8Array` chunks, which Node's
    // typings leave as `any`.
    evaluate: (): ReadableStream<Uint8Array> =>
      Stream.toReadableStream(Stream.make(compressed.slice())).pipeThrough(new DecompressionStream("deflate")),
    onError: () => "Corrupt" as const
  }).pipe(
    Stream.tap((inflated) =>
      Effect.flatMap(
        Ref.updateAndGet(room, (left) => left - inflated.length),
        (left) => (left < 0 ? Effect.fail("TooLarge" as const) : Effect.void)
      )
    ),
    Stream.mkUint8Array
  )

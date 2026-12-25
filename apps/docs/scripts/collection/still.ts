/** A small still of a picture. An animated WebP, which Bun's decoder refuses, gives its first frame. */
import { Array, Bytes, Data, Effect, Option } from "effect"

/** The bytes are no picture that can be read. */
export class NoPicture extends Data.TaggedError("NoPicture")<{ readonly cause: unknown }> {}

interface Chunk {
  readonly tag: string
  readonly body: Uint8Array
}

const tagAt = (bytes: Uint8Array, at: number) => new TextDecoder().decode(bytes.subarray(at, at + 4))

// The chunks of a RIFF file from `from` on. Each is padded to an even length.
const chunksOf = (bytes: Uint8Array, from: number): ReadonlyArray<Chunk> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: Array<Chunk> = []
  for (let at = from; at + 8 <= bytes.length;) {
    const length = view.getUint32(at + 4, true)
    chunks.push({ tag: tagAt(bytes, at), body: bytes.subarray(at + 8, at + 8 + length) })
    at += 8 + length + (length % 2)
  }
  return chunks
}

const uint32 = (value: number) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

const riff = (chunks: ReadonlyArray<Chunk>): Uint8Array => {
  const encoder = new TextEncoder()
  const body = Bytes.concat([
    encoder.encode("WEBP"),
    ...Array.flatMap(chunks, ({ body: held, tag }) => [
      encoder.encode(tag),
      uint32(held.length),
      held,
      new Uint8Array(held.length % 2)
    ])
  ])
  return Bytes.concat([encoder.encode("RIFF"), uint32(body.length), body])
}

/** The first frame of an animated WebP as a WebP of its own, and any other file as it is. */
export const firstFrame = (bytes: Uint8Array): Uint8Array => {
  if (tagAt(bytes, 0) !== "RIFF" || tagAt(bytes, 8) !== "WEBP") {
    return bytes
  }
  return Option.match(
    Array.findFirst(chunksOf(bytes, 12), ({ tag }) => tag === "ANMF"),
    {
      onNone: () => bytes,
      onSome: ({ body }) => {
        // A frame says where it goes in 16 bytes, of which 6 to 11 are its size, less one.
        const image = chunksOf(body, 16)
        const isTransparent = Array.some(image, ({ tag }) => tag === "ALPH")
        const header = new Uint8Array(10)
        header.set([0x10])
        header.set(body.subarray(6, 12), 4)
        return riff(isTransparent ? [{ tag: "VP8X", body: header }, ...image] : image)
      }
    }
  )
}

const wait = <A>(make: () => Promise<A>) =>
  Effect.tryPromise({ try: () => make(), catch: (cause) => new NoPicture({ cause }) })

/** A picture no larger than `longest` on either side, as WebP, and its size. */
export const still = Effect.fnUntraced(function* (bytes: Uint8Array, longest: number) {
  const picture = new Bun.Image(firstFrame(bytes))
  const small = picture.resize(longest, longest, { fit: "inside", withoutEnlargement: true }).webp({ quality: 74 })
  const made = yield* wait(() => small.bytes())
  const { height, width } = yield* wait(() => new Bun.Image(made).metadata())
  return { bytes: made, width, height }
})

/** The size of a picture that `still` made. */
export const sizeOf = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const { height, width } = yield* wait(() => new Bun.Image(bytes).metadata())
  return { width, height }
})

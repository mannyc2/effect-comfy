/**
 * What a photo's file says about its colours. A page draws in sRGB, so a photo with
 * more colours than that loses some of them, and the person should know.
 *
 * @since 0.0.0
 */
import { Effect, Schema } from "effect"

const text = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes)

const wordAt = (file: Uint8Array, at: number) => text(file.subarray(at, at + 4))

const numberAt = (file: Uint8Array, at: number, isLittle = false) =>
  new DataView(file.buffer, file.byteOffset, file.byteLength).getUint32(at, isLittle)

// A profile says in words which colours it is for. sRGB's say "sRGB" in some spelling, with a zero between the letters
// where they are written two bytes each, and a grey one has no colours to lose.
const isWide = (profile: Uint8Array): boolean =>
  profile.length > 128 && wordAt(profile, 16) === "RGB " && !/s\0?R\0?G\0?B/u.test(text(profile))

const inJpeg = (file: Uint8Array): boolean => {
  for (let at = 2; at + 18 < file.length && file[at] === 0xff && file[at + 1] !== 0xda;) {
    const length = file[at + 2]! * 256 + file[at + 3]!
    if (file[at + 1] === 0xe2 && text(file.subarray(at + 4, at + 15)) === "ICC_PROFILE") {
      return isWide(file.subarray(at + 18, at + 2 + length))
    }
    at += 2 + length
  }
  return false
}

class NotPacked extends Schema.TaggedError<NotPacked, { readonly brand: unique symbol }>()("NotPacked", {}) {}

const unpacked = (packed: Uint8Array) =>
  Effect.tryPromise({
    try: () =>
      new Response(
        new Blob([Uint8Array.from(packed)]).stream().pipeThrough(new DecompressionStream("deflate"))
      ).arrayBuffer(),
    catch: () => new NotPacked()
  }).pipe(
    Effect.map((bytes) => new Uint8Array(bytes)),
    // A profile that can't be read says nothing.
    Effect.orElseSucceed(() => new Uint8Array())
  )

const inPng = Effect.fnUntraced(function* (file: Uint8Array): Effect.fn.Return<boolean> {
  // Sixteen bits for each colour become eight.
  if (file[24] === 16) {
    return true
  }
  for (let at = 8; at + 12 < file.length && wordAt(file, at + 4) !== "IDAT";) {
    const length = numberAt(file, at)
    if (wordAt(file, at + 4) === "iCCP") {
      const chunk = file.subarray(at + 8, at + 8 + length)
      return isWide(yield* unpacked(chunk.subarray(chunk.indexOf(0) + 2)))
    }
    at += 12 + length
  }
  return false
})

const inWebp = (file: Uint8Array): boolean => {
  for (let at = 12; at + 8 < file.length;) {
    const length = numberAt(file, at + 4, true)
    if (wordAt(file, at) === "ICCP") {
      return isWide(file.subarray(at + 8, at + 8 + length))
    }
    at += 8 + length + (length % 2)
  }
  return false
}

/**
 * Whether a photo has finer or more colours than the eight bits of sRGB that a page keeps.
 *
 * @since 0.0.0
 * @category reading
 */
export const hasMoreColours = (file: Uint8Array): Effect.Effect<boolean> =>
  file[0] === 0xff && file[1] === 0xd8
    ? Effect.succeed(inJpeg(file))
    : wordAt(file, 1) === "PNG\r"
      ? inPng(file)
      : wordAt(file, 8) === "WEBP"
        ? Effect.succeed(inWebp(file))
        : Effect.succeed(false)

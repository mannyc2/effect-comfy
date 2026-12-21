/**
 * An image's format and size, read from its first bytes without decoding it:
 * PNG, JPEG, WebP (lossy, lossless and extended) and GIF.
 *
 * The size is the one ComfyUI's `LoadImage` gives the image, which first
 * turns it upright as its EXIF orientation says (Pillow's
 * `ImageOps.exif_transpose`): orientations 5 to 8 turn it a quarter, so they
 * swap width and height. The orientation comes from a JPEG's `Exif` segment,
 * a PNG's `eXIf` chunk and an extended WebP's `EXIF` chunk; a GIF holds none.
 * A PNG's `eXIf` is read only when it comes before the image data, where PNG
 * 3 requires it: Pillow also finds one after, by decoding the whole image. An
 * animation's size is its canvas.
 *
 * @since 0.0.4
 */
import { Array, Bytes, Effect, Option, Pull, Ref, Schema, Stream } from "effect"

/**
 * The formats `ImageInfo` reads.
 *
 * @since 0.0.4
 * @category models
 */
export const Format = Schema.Literals(["png", "jpeg", "webp", "gif"])

/**
 * @since 0.0.4
 * @category models
 */
export type Format = typeof Format.Type

/**
 * What an image's header says of it.
 *
 * @since 0.0.4
 * @category models
 */
export const ImageInfo = Schema.Struct({
  format: Format,
  width: Schema.Int.annotate({ description: "The width ComfyUI's LoadImage gives the image, turned upright" }),
  height: Schema.Int.annotate({ description: "The height ComfyUI's LoadImage gives the image, turned upright" }),
  orientation: Schema.Int.annotate({
    description: "The EXIF orientation, 1 (upright, or none given) to 8; 5 to 8 swap width and height"
  })
})

/**
 * @since 0.0.4
 * @category models
 */
export type ImageInfo = typeof ImageInfo.Type

const formatNames: Readonly<Record<Format, string>> = { png: "PNG", jpeg: "JPEG", webp: "WebP", gif: "GIF" }

/**
 * Bytes `ImageInfo` cannot read a size from. `reason` says why:
 *
 * - `"unknown-format"`: they begin as none of the formats it reads.
 * - `"truncated"`: they end before the header does; `format` is what they
 *   began as.
 * - `"malformed"`: the header breaks its format's rules, such as a PNG whose
 *   first chunk is not `IHDR`, or a size of zero.
 *
 * @since 0.0.4
 * @category errors
 */
export class UnreadableImage extends Schema.TaggedError<UnreadableImage, { readonly brand: unique symbol }>()(
  "UnreadableImage",
  {
    reason: Schema.Literals(["unknown-format", "truncated", "malformed"]),
    format: Schema.optional(Format)
  }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    const name = this.format === undefined ? "image" : formatNames[this.format]
    if (this.reason === "truncated") {
      return `The ${name} ends before its header does`
    }
    if (this.reason === "malformed") {
      return `The ${name}'s header breaks the rules of its format`
    }
    return "The bytes are not a PNG, JPEG, WebP or GIF image"
  }
}

// The input ended where the header needed more.
class End extends Schema.TaggedError<End, { readonly brand: unique symbol }>()("End", {}) {}

const isEnd = Schema.is(End)

// Where a parser reads, from the start of the image. `peek` gives up to
// `length` bytes without taking them, fewer where the input ends; `read`
// takes exactly `length` and `skip` drops them, both failing with `End` where
// it ends first.
interface Reader<E> {
  readonly peek: (length: number) => Effect.Effect<Uint8Array, E>
  readonly read: (length: number) => Effect.Effect<Uint8Array, End | E>
  readonly skip: (length: number) => Effect.Effect<void, End | E>
  /** How many bytes were taken or dropped. */
  readonly position: Effect.Effect<number>
}

const bytesReader = (bytes: Uint8Array): Effect.Effect<Reader<never>> =>
  Effect.map(Ref.make(0), (at) => {
    const read = (length: number) =>
      Effect.flatMap(
        Ref.getAndUpdate(at, (start) => start + length),
        (start) =>
          start + length > bytes.length ? Effect.fail(new End()) : Effect.succeed(bytes.subarray(start, start + length))
      )
    return {
      peek: (length) => Effect.map(Ref.get(at), (start) => bytes.subarray(start, start + length)),
      read,
      skip: (length) => Effect.asVoid(read(length)),
      position: Ref.get(at)
    }
  })

// Holds only what a read asks for that the stream has given: a skip drops
// chunks as they come.
const streamReader = <E>(pull: Pull.Pull<Array.NonEmptyReadonlyArray<Uint8Array>, E>): Effect.Effect<Reader<E>> =>
  Effect.gen(function* () {
    const held = yield* Ref.make<Uint8Array>(new Uint8Array(0))
    const ended = yield* Ref.make(false)
    const taken = yield* Ref.make(0)
    // The next chunk, or none at the end of the stream.
    const next = Effect.flatMap(Ref.get(ended), (done) =>
      done
        ? Effect.succeedNone
        : Pull.matchEffect(pull, {
            onSuccess: (chunks) => Effect.succeedSome(Bytes.concat(chunks)),
            onDone: () => Effect.as(Ref.set(ended, true), Option.none<Uint8Array>()),
            onFailure: (cause) => Effect.failCause(cause)
          })
    )
    const fill = Effect.fnUntraced(function* (length: number) {
      const start = yield* Ref.get(held)
      const parts = [start]
      let size = start.length
      while (size < length) {
        const chunk = yield* next
        if (Option.isNone(chunk)) {
          break
        }
        parts.push(chunk.value)
        size += chunk.value.length
      }
      const bytes = parts.length === 1 ? start : Bytes.concat(parts)
      yield* Ref.set(held, bytes)
      return bytes
    })
    return {
      peek: (length) => Effect.map(fill(length), (bytes) => bytes.subarray(0, length)),
      read: Effect.fnUntraced(function* (length: number) {
        const bytes = yield* fill(length)
        if (bytes.length < length) {
          return yield* new End()
        }
        yield* Ref.set(held, bytes.subarray(length))
        yield* Ref.update(taken, (count) => count + length)
        return bytes.subarray(0, length)
      }),
      skip: Effect.fnUntraced(function* (length: number) {
        let left = length
        let bytes = yield* Ref.get(held)
        while (bytes.length < left) {
          left -= bytes.length
          const chunk = yield* next
          if (Option.isNone(chunk)) {
            yield* Ref.set(held, new Uint8Array(0))
            return yield* new End()
          }
          bytes = chunk.value
        }
        yield* Ref.set(held, bytes.subarray(left))
        return yield* Ref.update(taken, (count) => count + length)
      }),
      position: Ref.get(taken)
    }
  })

const latin1 = new TextDecoder("latin1")

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const text = (bytes: Uint8Array, start: number, length: number): string =>
  latin1.decode(bytes.subarray(start, start + length))

const utf8 = new TextEncoder()

const pngSignature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
// Pillow takes a JPEG only when its first marker follows the start of image.
const jpegSignature = new Uint8Array([0xff, 0xd8, 0xff])
const gifSignatures = [utf8.encode("GIF87a"), utf8.encode("GIF89a")]
const riff = utf8.encode("RIFF")
const webpMark = utf8.encode("WEBP")
const exifPrefix = utf8.encode("Exif\0\0")

// Whether `head` begins as `signature` does, as far as either goes.
const agrees = (head: Uint8Array, signature: Uint8Array): boolean => {
  const length = Math.min(head.length, signature.length)
  return Bytes.Equivalence(head.subarray(0, length), signature.subarray(0, length))
}

const startsWith = (head: Uint8Array, signature: Uint8Array): boolean =>
  head.length >= signature.length && agrees(head, signature)

// The format `head` is, or, when it is too short to tell, may be.
const formatOf = (head: Uint8Array): Option.Option<{ readonly format: Format; readonly whole: boolean }> => {
  if (head.length === 0) {
    return Option.none()
  }
  const webp = agrees(head, riff) && (head.length <= 8 || agrees(head.subarray(8), webpMark))
  const candidates: ReadonlyArray<readonly [format: Format, agrees: boolean, whole: boolean]> = [
    ["png", agrees(head, pngSignature), head.length >= pngSignature.length],
    ["jpeg", agrees(head, jpegSignature), head.length >= jpegSignature.length],
    ["gif", Array.some(gifSignatures, (signature) => agrees(head, signature)), head.length >= 6],
    ["webp", webp, head.length >= 12]
  ]
  return Option.map(
    Array.findFirst(candidates, ([, matches]) => matches),
    ([format, , whole]) => ({ format, whole })
  )
}

const malformed = (format: Format) => Effect.fail(new UnreadableImage({ reason: "malformed", format }))

// The size as `LoadImage` gives it: an orientation of 5 to 8 turns the
// stored image a quarter.
const sized = (format: Format, stored: readonly [width: number, height: number], orientation: number) =>
  stored[0] === 0 || stored[1] === 0
    ? malformed(format)
    : Effect.succeed<ImageInfo>({
        format,
        width: orientation >= 5 ? stored[1] : stored[0],
        height: orientation >= 5 ? stored[0] : stored[1],
        orientation
      })

// The most of an EXIF block read: the orientation sits in its first
// directory, at its start.
const maxExifBytes = 64 * 1024

// The orientation tag (0x0112) of TIFF data, as EXIF holds it, in the first
// directory; 1 when it is not there or not 1 to 8, which Pillow leaves as is.
const orientationOf = (exif: Uint8Array): number => {
  const tiff = startsWith(exif, exifPrefix) ? exif.subarray(exifPrefix.length) : exif
  if (tiff.length < 8) {
    return 1
  }
  const order = text(tiff, 0, 2)
  if (order !== "II" && order !== "MM") {
    return 1
  }
  const little = order === "II"
  const data = view(tiff)
  if (data.getUint16(2, little) !== 42) {
    return 1
  }
  const directory = data.getUint32(4, little)
  if (directory + 2 > tiff.length) {
    return 1
  }
  const entries = data.getUint16(directory, little)
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12
    if (entry + 12 > tiff.length) {
      return 1
    }
    if (data.getUint16(entry, little) === 0x0112) {
      // One SHORT (3), as EXIF says, or LONG (4), which Pillow reads as well.
      // Of another type or count, the entry may hold an offset instead.
      const type = data.getUint16(entry + 2, little)
      if ((type !== 3 && type !== 4) || data.getUint32(entry + 4, little) !== 1) {
        return 1
      }
      const value = type === 4 ? data.getUint32(entry + 8, little) : data.getUint16(entry + 8, little)
      return value >= 1 && value <= 8 ? value : 1
    }
  }
  return 1
}

const readPng = Effect.fnUntraced(function* <E>(reader: Reader<E>) {
  yield* reader.skip(pngSignature.length)
  const header = yield* reader.read(8 + 13 + 4)
  if (view(header).getUint32(0) !== 13 || text(header, 4, 4) !== "IHDR") {
    return yield* malformed("png")
  }
  const stored = [view(header).getUint32(8), view(header).getUint32(12)] as const
  let orientation: number | undefined
  while (orientation === undefined) {
    const chunk = yield* reader.read(8)
    const length = view(chunk).getUint32(0)
    const type = text(chunk, 4, 4)
    if (type === "IDAT" || type === "IEND") {
      orientation = 1
    } else if (type === "eXIf") {
      orientation = orientationOf(yield* reader.read(Math.min(length, maxExifBytes)))
    } else {
      yield* reader.skip(length + 4)
    }
  }
  return yield* sized("png", stored, orientation)
})

// The markers Pillow takes as standing alone, with no length after them: JPG
// (0xc8), the restarts and the start and end of image (0xd0 to 0xd9), and
// JPG0 to JPG13 (0xf0 to 0xfd).
const standsAlone = (marker: number): boolean =>
  marker === 0xc8 || (marker >= 0xd0 && marker <= 0xd9) || (marker >= 0xf0 && marker <= 0xfd)

// The markers whose segment Pillow reads the size from: SOF0 to SOF15 but DHT
// (0xc4), JPG (0xc8) and DAC (0xcc), and DHP (0xde).
const holdsSize = (marker: number): boolean =>
  (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) || marker === 0xde

// As Pillow reads a JPEG: every marker up to the start of the scan, the size
// from the frame header (the last, should there be several) and the
// orientation from the first `Exif` segment, wherever each is.
const readJpeg = Effect.fnUntraced(function* <E>(reader: Reader<E>) {
  // The start of image; the 0xff after it begins the first marker.
  yield* reader.skip(2)
  let stored: readonly [width: number, height: number] | undefined
  let orientation: number | undefined
  let marker = 0
  while (marker !== 0xda) {
    // Pillow passes over any byte that does not start a marker, an escaped
    // 0xff (0xff 0x00) and the fill bytes (0xff) before a marker.
    marker = view(yield* reader.read(1)).getUint8(0) === 0xff ? 0xff : 0
    while (marker === 0xff) {
      marker = view(yield* reader.read(1)).getUint8(0)
    }
    if (marker === 0x00 || standsAlone(marker)) {
      continue
    }
    if (marker < 0xc0) {
      return yield* malformed("jpeg")
    }
    if (marker !== 0xda) {
      const length = view(yield* reader.read(2)).getUint16(0) - 2
      if (length < 0) {
        return yield* malformed("jpeg")
      }
      if (marker === 0xe1 && orientation === undefined) {
        const segment = yield* reader.read(length)
        if (startsWith(segment, exifPrefix)) {
          orientation = orientationOf(segment)
        }
      } else if (holdsSize(marker)) {
        // Precision, height, width, then the number of components.
        const frame = yield* reader.read(length)
        if (frame.length < 6) {
          return yield* malformed("jpeg")
        }
        stored = [view(frame).getUint16(3), view(frame).getUint16(1)]
      } else {
        yield* reader.skip(length)
      }
    }
  }
  if (stored === undefined) {
    return yield* malformed("jpeg")
  }
  return yield* sized("jpeg", stored, orientation ?? 1)
})

// A RIFF chunk's data is padded to an even length.
const padded = (length: number) => length + (length % 2)

const readWebp = Effect.fnUntraced(function* <E>(reader: Reader<E>) {
  const file = yield* reader.read(12)
  const fileEnd = 8 + view(file).getUint32(4, true)
  const chunk = yield* reader.read(8)
  const type = text(chunk, 0, 4)
  const size = view(chunk).getUint32(4, true)
  if (size < (type === "VP8L" ? 5 : 10)) {
    return yield* malformed("webp")
  }
  if (type === "VP8 ") {
    // A key frame: a 3-byte tag whose lowest bit is 0, the start code
    // 9d 01 2a, then 14-bit sizes.
    const frame = yield* reader.read(10)
    const data = view(frame)
    if (
      (data.getUint8(0) & 1) !== 0 ||
      data.getUint8(3) !== 0x9d ||
      data.getUint8(4) !== 0x01 ||
      data.getUint8(5) !== 0x2a
    ) {
      return yield* malformed("webp")
    }
    return yield* sized("webp", [data.getUint16(6, true) & 0x3fff, data.getUint16(8, true) & 0x3fff], 1)
  }
  if (type === "VP8L") {
    // The signature 0x2f, then the width and height less one, 14 bits each.
    const header = yield* reader.read(5)
    if (view(header).getUint8(0) !== 0x2f) {
      return yield* malformed("webp")
    }
    const bits = view(header).getUint32(1, true)
    return yield* sized("webp", [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1], 1)
  }
  if (type !== "VP8X") {
    return yield* malformed("webp")
  }
  // Flags, three reserved bytes, then the canvas width and height less one,
  // 24 bits each.
  const header = yield* reader.read(10)
  const data = view(header)
  const stored = [
    data.getUint16(4, true) + data.getUint8(6) * 0x10000 + 1,
    data.getUint16(7, true) + data.getUint8(9) * 0x10000 + 1
  ] as const
  yield* reader.skip(padded(size) - 10)
  const hasExif = (data.getUint8(0) & 0x08) !== 0
  let orientation = hasExif ? undefined : 1
  // The EXIF chunk comes after the image data.
  while (orientation === undefined) {
    // Bytes too few for a chunk's header are not one.
    if ((yield* reader.position) + 8 > fileEnd) {
      orientation = 1
    } else {
      const next = yield* reader.read(8)
      const length = view(next).getUint32(4, true)
      if (text(next, 0, 4) === "EXIF") {
        orientation = orientationOf(yield* reader.read(Math.min(length, maxExifBytes)))
      } else {
        yield* reader.skip(padded(length))
      }
    }
  }
  return yield* sized("webp", stored, orientation)
})

const readGif = Effect.fnUntraced(function* <E>(reader: Reader<E>) {
  // The signature, then the logical screen's width and height.
  const header = yield* reader.read(10)
  return yield* sized("gif", [view(header).getUint16(6, true), view(header).getUint16(8, true)], 1)
})

const readers: Readonly<Record<Format, <E>(reader: Reader<E>) => Effect.Effect<ImageInfo, UnreadableImage | End | E>>> =
  { png: readPng, jpeg: readJpeg, webp: readWebp, gif: readGif }

const readFrom = Effect.fnUntraced(function* <E>(reader: Reader<E>): Effect.fn.Return<ImageInfo, UnreadableImage | E> {
  const found = formatOf(yield* reader.peek(12))
  if (Option.isNone(found)) {
    return yield* new UnreadableImage({ reason: "unknown-format" })
  }
  const { format, whole } = found.value
  const truncated = new UnreadableImage({ reason: "truncated", format })
  if (!whole) {
    return yield* truncated
  }
  return yield* readers[format](reader).pipe(
    Effect.catchIf(
      (error): error is End => isEnd(error),
      () => Effect.fail(truncated)
    )
  )
})

/**
 * Reads an image's format and size from `bytes`, which must hold its header:
 * a PNG's chunks up to its image data, a JPEG's segments up to its scan, a
 * WebP's first chunk, and, for an extended WebP with EXIF, up to its `EXIF`
 * chunk.
 *
 * **Example** (Reading the size of a PNG)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ImageInfo } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const info = Effect.runSync(ImageInfo.fromBytes(FakeComfy.imageBytes))
 * info // => { format: "png", width: 2, height: 2, orientation: 1 }
 *
 * const cut = Effect.runSync(Effect.flip(ImageInfo.fromBytes(FakeComfy.imageBytes.subarray(0, 20))))
 * cut.reason // => "truncated"
 * ```
 *
 * @since 0.0.4
 * @category reading
 */
export const fromBytes = (bytes: Uint8Array): Effect.Effect<ImageInfo, UnreadableImage> =>
  Effect.flatMap(bytesReader(bytes), (reader) => readFrom(reader))

/**
 * Reads an image's format and size from the start of `stream`, taking only
 * what the header needs. It holds at most one read of the header (64 KiB at
 * the most) and the chunk that read ends in: chunks and segments that say
 * nothing of the size are dropped as they come. It then stops the stream, so
 * reading a download this way closes its request.
 *
 * **Example** (Reading the size of an image as it downloads)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { ImageInfo } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * // The header, then image data that never ends.
 * const endless = Stream.concat(Stream.make(FakeComfy.imageBytes), Stream.forever(Stream.make(new Uint8Array(64))))
 *
 * Effect.runSync(ImageInfo.fromStream(endless)).width // => 2
 * ```
 *
 * @since 0.0.4
 * @category reading
 */
export const fromStream = <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>
): Effect.Effect<ImageInfo, UnreadableImage | E, R> =>
  Effect.scoped(
    Effect.flatMap(Stream.toPull(stream), (pull) => Effect.flatMap(streamReader(pull), (reader) => readFrom(reader)))
  )

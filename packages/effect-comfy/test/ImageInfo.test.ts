import { assert, describe, it } from "@effect/vitest"
import { Array, Bytes, Effect, Option, Predicate, Ref, Schema, Stream } from "effect"
import { ImageInfo } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"

// Image files built byte by byte, so each test says what the header holds.
// Pillow opens each of them with the size and orientation the tests expect.

type Part = Uint8Array | ReadonlyArray<number>

const bytes = (...parts: ReadonlyArray<Part>): Uint8Array =>
  Bytes.concat(Array.map(parts, (part) => Uint8Array.from(part)))

const encoder = new TextEncoder()
const ascii = (text: string): Uint8Array => encoder.encode(text)

const u16be = (value: number) => [value >>> 8, value & 0xff]
const u16le = (value: number) => [value & 0xff, value >>> 8]
const u24le = (value: number) => [value & 0xff, (value >>> 8) & 0xff, value >>> 16]
const u32be = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
const u32le = (value: number) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24]

type ByteOrder = "II" | "MM"

// TIFF data as EXIF holds it: the header, then a first directory with an
// image width before the orientation.
const tiff = (order: ByteOrder, orientation: number): Uint8Array => {
  const u16 = order === "II" ? u16le : u16be
  const u32 = order === "II" ? u32le : u32be
  const short = (tag: number, value: number) => [...u16(tag), ...u16(3), ...u32(1), ...u16(value), 0, 0]
  return bytes(ascii(order), u16(42), u32(8), u16(2), short(0x0100, 640), short(0x0112, orientation), u32(0))
}

// JPEG

const segment = (marker: number, data: Part) => bytes([0xff, marker], u16be(data.length + 2), data)
const jfif = segment(0xe0, bytes(ascii("JFIF\0"), [1, 1, 0], u16be(1), u16be(1), [0, 0]))
const exif = (order: ByteOrder, orientation: number) =>
  segment(0xe1, bytes(ascii("Exif\0\0"), tiff(order, orientation)))
const xmp = segment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x='adobe:ns:meta/'/>"))
const huffmanTable = segment(0xc4, bytes([0x00], new Uint8Array(16)))
// A frame header of one component: precision, height, width, components.
const frame = (width: number, height: number, marker = 0xc0) =>
  segment(marker, bytes([8], u16be(height), u16be(width), [1, 1, 0x11, 0]))
// The start of scan, then entropy-coded data, which escapes a 0xff, and the
// end of image.
const scan = bytes(segment(0xda, [1, 1, 0, 0, 0x3f, 0]), [0x12, 0xff, 0x00, 0x34], [0xff, 0xd9])
const jpeg = (...segments: ReadonlyArray<Part>) => bytes([0xff, 0xd8], ...segments, scan)

// PNG

const ihdr = (width: number, height: number) =>
  Samples.pngChunk("IHDR", bytes(u32be(width), u32be(height), [8, 6, 0, 0, 0]))
const idat = Samples.pngChunk("IDAT", Uint8Array.from([0x78, 0x9c, 0x63, 0x60, 0, 0, 0, 2, 0, 1]))
const eXIf = (order: ByteOrder, orientation: number) => Samples.pngChunk("eXIf", tiff(order, orientation))

// WebP

const riffChunk = (type: string, data: Uint8Array) =>
  bytes(ascii(type), u32le(data.length), data, data.length % 2 === 1 ? [0] : [])
const webp = (...chunks: ReadonlyArray<Uint8Array>) => {
  const body = bytes(ascii("WEBP"), ...chunks)
  return bytes(ascii("RIFF"), u32le(body.length), body)
}
// A lossy key frame: its tag (shown, a first partition of one byte), the
// start code, the 14-bit width and height, then data.
const vp8 = (width: number, height: number) =>
  riffChunk("VP8 ", bytes([0x30, 0x00, 0x00, 0x9d, 0x01, 0x2a], u16le(width), u16le(height), new Uint8Array(9)))
// A lossless image: the signature, the width and height less one in 14 bits
// each, then data.
const vp8l = (width: number, height: number) =>
  riffChunk("VP8L", bytes([0x2f], u32le((width - 1) | ((height - 1) << 14)), new Uint8Array(8)))
const exifFlag = 0x08
const animationFlag = 0x02
// The extended header: flags, then the canvas width and height less one in
// 24 bits each.
const vp8x = (flags: number, width: number, height: number) =>
  riffChunk("VP8X", bytes([flags, 0, 0, 0], u24le(width - 1), u24le(height - 1)))
const webpExif = (data: Uint8Array) => riffChunk("EXIF", data)
// An animation: its background and loop count, then one 16 by 16 frame at
// the canvas's corner.
const animation = [
  riffChunk("ANIM", new Uint8Array(6)),
  riffChunk("ANMF", bytes(u24le(0), u24le(0), u24le(15), u24le(15), u24le(100), [0], vp8(16, 16)))
]

// GIF: the logical screen, a two-colour table, then one 1 by 1 frame.
const gif = (width: number, height: number) =>
  bytes(
    ascii("GIF89a"),
    u16le(width),
    u16le(height),
    [0x80, 0, 0],
    [0, 0, 0, 0xff, 0xff, 0xff],
    [0x2c],
    u16le(0),
    u16le(0),
    u16le(1),
    u16le(1),
    [0],
    [2, 2, 0x44, 0x01, 0],
    [0x3b]
  )

const image = (format: ImageInfo.Format, width: number, height: number, orientation = 1): ImageInfo.ImageInfo => ({
  format,
  width,
  height,
  orientation
})

const samples: ReadonlyArray<readonly [name: string, file: Uint8Array, info: ImageInfo.ImageInfo]> = [
  ["FakeComfy's PNG", FakeComfy.imageBytes, image("png", 2, 2)],
  ["a PNG", Samples.png(ihdr(640, 480), Samples.pngText("prompt", "{}"), idat), image("png", 640, 480)],
  ["a PNG with eXIf", Samples.png(ihdr(640, 480), eXIf("MM", 6), idat), image("png", 480, 640, 6)],
  ["a JPEG", jpeg(jfif, frame(640, 480)), image("jpeg", 640, 480)],
  ["a JPEG with Exif", jpeg(jfif, exif("II", 8), frame(640, 480)), image("jpeg", 480, 640, 8)],
  ["a progressive JPEG", jpeg(huffmanTable, frame(640, 480, 0xc2)), image("jpeg", 640, 480)],
  ["a lossy WebP", webp(vp8(640, 480)), image("webp", 640, 480)],
  ["a lossless WebP", webp(vp8l(640, 480)), image("webp", 640, 480)],
  ["an extended WebP", webp(vp8x(0, 640, 480), vp8(640, 480)), image("webp", 640, 480)],
  [
    "an extended WebP with EXIF",
    webp(vp8x(exifFlag, 640, 480), vp8(640, 480), webpExif(tiff("II", 5))),
    image("webp", 480, 640, 5)
  ],
  ["an animated WebP", webp(vp8x(animationFlag, 70000, 16), ...animation), image("webp", 70000, 16)],
  ["a GIF", gif(640, 480), image("gif", 640, 480)]
]

type Failure = { readonly reason: ImageInfo.UnreadableImage["reason"]; readonly format?: ImageInfo.Format }

const failed = (reason: Failure["reason"], format?: ImageInfo.Format): Failure =>
  format === undefined ? { reason } : { reason, format }

// What reading gives, success or failure, as a plain value to compare.
const outcome = (
  read: Effect.Effect<ImageInfo.ImageInfo, ImageInfo.UnreadableImage>
): Effect.Effect<ImageInfo.ImageInfo | Failure> =>
  Effect.match(read, {
    onFailure: (error): ImageInfo.ImageInfo | Failure => failed(error.reason, error.format),
    onSuccess: (info): ImageInfo.ImageInfo | Failure => info
  })

const ofBytes = (file: Uint8Array) => outcome(ImageInfo.fromBytes(file))

// The file as a stream, in pieces of `size` bytes, one piece to a pull.
const pieces = (file: Uint8Array, size: number) =>
  Stream.fromIterable(
    Array.makeBy(Math.ceil(file.length / size), (index) => file.subarray(index * size, (index + 1) * size))
  ).pipe(Stream.rechunk(1))

const ofStream = (file: Uint8Array, size: number) => outcome(ImageInfo.fromStream(pieces(file, size)))

class Broken extends Schema.TaggedError<Broken, { readonly brand: unique symbol }>()("Broken", {}) {}

describe("ImageInfo", () => {
  it.effect("reads the format and size of each format", () =>
    Effect.gen(function* () {
      for (const [name, file, info] of samples) {
        assert.deepStrictEqual(yield* ofBytes(file), info, name)
      }
    })
  )

  it.effect("reads the same from a stream, however it is cut into pieces", () =>
    Effect.gen(function* () {
      for (const [name, file, info] of samples) {
        for (const size of [1, 3, 64, file.length]) {
          assert.deepStrictEqual(yield* ofStream(file, size), info, `${name} in pieces of ${size}`)
        }
      }
    })
  )

  it.effect("is truncated, as the format it began as, until the header ends, and reads from there on", () =>
    Effect.gen(function* () {
      for (const [name, file, info] of samples) {
        const truncated = failed("truncated", info.format)
        const outcomes = yield* Effect.forEach(Array.range(1, file.length), (cut) => ofBytes(file.subarray(0, cut)))
        // Cuts 1 to `end` are truncated; from `end + 1`, the length of the header, they read.
        const end = Option.getOrElse(
          Array.findFirstIndex(outcomes, (read) => "width" in read),
          () => assert.fail(`${name} never reads`)
        )
        assert.deepStrictEqual(
          Array.take(outcomes, end),
          Array.makeBy(end, () => truncated),
          name
        )
        assert.deepStrictEqual(
          Array.drop(outcomes, end),
          Array.makeBy(file.length - end, () => info),
          name
        )
        // A stream that ends early is the same.
        assert.deepStrictEqual(yield* ofStream(file.subarray(0, end), 1), truncated, name)
      }
    })
  )

  it.effect("needs no more of a file than its header", () =>
    Effect.gen(function* () {
      // Up to the IDAT chunk's length and type.
      const png = Samples.png(ihdr(640, 480), idat)
      assert.deepStrictEqual(yield* ofBytes(png.subarray(0, 8 + 25 + 8)), image("png", 640, 480))
      // Up to the start of scan's marker.
      const photo = jpeg(jfif, exif("MM", 6), frame(640, 480))
      assert.deepStrictEqual(
        yield* ofBytes(photo.subarray(0, photo.length - scan.length + 2)),
        image("jpeg", 480, 640, 6)
      )
      // The first chunk, for a WebP with no EXIF.
      const lossy = webp(vp8x(0, 640, 480), vp8(640, 480), webpExif(tiff("II", 6)))
      assert.deepStrictEqual(yield* ofBytes(lossy.subarray(0, 12 + 18)), image("webp", 640, 480))
    })
  )

  describe("the EXIF orientation", () => {
    it.effect("swaps the width and height for orientations 5 to 8, in either byte order", () =>
      Effect.gen(function* () {
        for (const order of ["II", "MM"] as const) {
          for (const orientation of Array.range(1, 8)) {
            const turned = orientation >= 5
            assert.deepStrictEqual(
              yield* ofBytes(jpeg(jfif, exif(order, orientation), frame(640, 480))),
              image("jpeg", turned ? 480 : 640, turned ? 640 : 480, orientation),
              `${order} ${orientation}`
            )
          }
        }
      })
    )

    it.effect("is 1 when the tag is out of range, absent, or its data cut short", () =>
      Effect.gen(function* () {
        const upright = image("jpeg", 640, 480)
        assert.deepStrictEqual(yield* ofBytes(jpeg(exif("II", 0), frame(640, 480))), upright)
        assert.deepStrictEqual(yield* ofBytes(jpeg(exif("MM", 9), frame(640, 480))), upright)
        assert.deepStrictEqual(yield* ofBytes(jpeg(jfif, frame(640, 480))), upright)
        const cut = tiff("II", 6).subarray(0, 20)
        assert.deepStrictEqual(
          yield* ofBytes(jpeg(segment(0xe1, bytes(ascii("Exif\0\0"), cut)), frame(640, 480))),
          upright
        )
        assert.deepStrictEqual(yield* ofBytes(jpeg(segment(0xe1, ascii("Exif\0\0")), frame(640, 480))), upright)
        // An entry of another type or count can hold an offset, here 6.
        for (const [type, count] of [
          [2, 6],
          [3, 3],
          [4, 2]
        ] as const) {
          const entry = bytes(ascii("II"), u16le(42), u32le(8), u16le(1), u16le(0x0112), u16le(type))
          const other = bytes(entry, u32le(count), u32le(6), u32le(0))
          assert.deepStrictEqual(
            yield* ofBytes(jpeg(segment(0xe1, bytes(ascii("Exif\0\0"), other)), frame(640, 480))),
            upright,
            `type ${type}, count ${count}`
          )
        }
      })
    )

    it.effect("reads an orientation stored as a LONG, as Pillow does", () =>
      Effect.gen(function* () {
        const long = bytes(
          ascii("MM"),
          u16be(42),
          u32be(8),
          u16be(1),
          u16be(0x0112),
          u16be(4),
          u32be(1),
          u32be(6),
          u32be(0)
        )
        assert.deepStrictEqual(
          yield* ofBytes(jpeg(segment(0xe1, bytes(ascii("Exif\0\0"), long)), frame(640, 480))),
          image("jpeg", 480, 640, 6)
        )
      })
    )
  })

  describe("JPEG", () => {
    it.effect("takes the orientation from the first Exif segment before the scan, wherever it is", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* ofBytes(jpeg(jfif, xmp, frame(640, 480), exif("MM", 6), exif("MM", 3))),
          image("jpeg", 480, 640, 6)
        )
      })
    )

    it.effect("takes the size from the last frame header, and not from DHT, JPG or DAC", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* ofBytes(jpeg(frame(10, 10), huffmanTable, [0xff, 0xc8], segment(0xcc, [0, 0]), frame(640, 480, 0xc1))),
          image("jpeg", 640, 480)
        )
      })
    )

    it.effect("passes over bytes that start no marker, fill bytes and markers that stand alone", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* ofBytes(
            jpeg(jfif, [0x00, 0x12, 0xff, 0x00], [0xff, 0xff, 0xff], frame(640, 480), [0xff, 0xd0, 0xff, 0xd9])
          ),
          image("jpeg", 640, 480)
        )
      })
    )

    it.effect("is malformed with no frame header, a marker Pillow does not know, or a length under 2", () =>
      Effect.gen(function* () {
        const malformed = failed("malformed", "jpeg")
        assert.deepStrictEqual(yield* ofBytes(jpeg(jfif)), malformed)
        assert.deepStrictEqual(yield* ofBytes(jpeg([0xff, 0x42], frame(640, 480))), malformed)
        assert.deepStrictEqual(yield* ofBytes(jpeg([0xff, 0xe0, 0x00, 0x01], frame(640, 480))), malformed)
        assert.deepStrictEqual(yield* ofBytes(jpeg(segment(0xc0, [8, 0, 1, 0, 1]))), malformed)
        assert.deepStrictEqual(yield* ofBytes(jpeg(frame(0, 480))), malformed)
      })
    )
  })

  describe("WebP frames", () => {
    it.effect("is malformed when the image chunk is too short for its header, or is no key frame", () =>
      Effect.gen(function* () {
        const malformed = failed("malformed", "webp")
        const after = new Uint8Array(16)
        assert.deepStrictEqual(yield* ofBytes(webp(riffChunk("VP8 ", vp8(640, 480).subarray(8, 14)), after)), malformed)
        assert.deepStrictEqual(
          yield* ofBytes(webp(riffChunk("VP8L", vp8l(640, 480).subarray(8, 12)), after)),
          malformed
        )
        const interframe = bytes([0x31], vp8(640, 480).subarray(9))
        assert.deepStrictEqual(yield* ofBytes(webp(riffChunk("VP8 ", interframe))), malformed)
      })
    )

    it.effect("reads one whose flags promise EXIF it lacks, with bytes too few for a chunk at its end", () =>
      Effect.gen(function* () {
        const file = webp(vp8x(exifFlag, 640, 480), vp8(640, 480), Uint8Array.from([0, 0, 0]))
        assert.deepStrictEqual(yield* ofBytes(file), image("webp", 640, 480))
      })
    )
  })

  describe("PNG", () => {
    it.effect("reads eXIf only before the image data", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* ofBytes(Samples.png(ihdr(640, 480), Samples.pngText("prompt", "{}"), eXIf("II", 7), idat)),
          image("png", 480, 640, 7)
        )
        assert.deepStrictEqual(yield* ofBytes(Samples.png(ihdr(640, 480), idat, eXIf("II", 7))), image("png", 640, 480))
      })
    )

    it.effect("is malformed when the first chunk is not IHDR, or a side is zero", () =>
      Effect.gen(function* () {
        const malformed = failed("malformed", "png")
        assert.deepStrictEqual(yield* ofBytes(Samples.png(Samples.pngText("prompt", "{}"), ihdr(640, 480))), malformed)
        assert.deepStrictEqual(yield* ofBytes(Samples.png(ihdr(0, 480), idat)), malformed)
      })
    )
  })

  describe("WebP", () => {
    it.effect("reads EXIF, with or without its Exif prefix, only where the extended header flags it", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* ofBytes(
            webp(vp8x(exifFlag, 640, 480), vp8l(640, 480), webpExif(bytes(ascii("Exif\0\0"), tiff("MM", 6))))
          ),
          image("webp", 480, 640, 6)
        )
        assert.deepStrictEqual(
          yield* ofBytes(webp(vp8x(0, 640, 480), vp8(640, 480), webpExif(tiff("II", 6)))),
          image("webp", 640, 480)
        )
        // Flagged, but the file ends without one.
        assert.deepStrictEqual(yield* ofBytes(webp(vp8x(exifFlag, 640, 480), vp8(640, 480))), image("webp", 640, 480))
      })
    )

    it.effect("is malformed when the first chunk is no image, or its image header is wrong", () =>
      Effect.gen(function* () {
        const malformed = failed("malformed", "webp")
        assert.deepStrictEqual(yield* ofBytes(webp(riffChunk("ALPH", new Uint8Array(16)))), malformed)
        assert.deepStrictEqual(
          yield* ofBytes(webp(riffChunk("VP8 ", bytes([0x30, 0, 0, 0x9d, 0x01, 0x2b], new Uint8Array(8))))),
          malformed
        )
        assert.deepStrictEqual(yield* ofBytes(webp(riffChunk("VP8L", bytes([0x2e], new Uint8Array(8))))), malformed)
        assert.deepStrictEqual(yield* ofBytes(webp(riffChunk("VP8X", new Uint8Array(6)))), malformed)
      })
    )
  })

  it.effect("is malformed for a GIF with a side of zero", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* ofBytes(gif(640, 0)), failed("malformed", "gif"))
    })
  )

  it.effect("does not know bytes that begin as no format it reads", () =>
    Effect.gen(function* () {
      const unknown = failed("unknown-format")
      const files = [
        new Uint8Array(),
        bytes(ascii("BM"), new Uint8Array(40)),
        bytes(ascii("RIFF"), u32le(4), ascii("WAVE")),
        bytes(ascii("GIF90a"), new Uint8Array(8)),
        // Pillow takes a JPEG only when a marker follows its start of image.
        bytes([0xff, 0xd8, 0x00], frame(640, 480)),
        Uint8Array.from([0x89, 0x50, 0x4e, 0x48])
      ]
      for (const file of files) {
        assert.deepStrictEqual(yield* ofBytes(file), unknown)
      }
    })
  )

  it("says why it cannot read the bytes", () => {
    assert.strictEqual(
      new ImageInfo.UnreadableImage(failed("unknown-format")).message,
      "The bytes are not a PNG, JPEG, WebP or GIF image"
    )
    assert.strictEqual(
      new ImageInfo.UnreadableImage(failed("truncated", "webp")).message,
      "The WebP ends before its header does"
    )
    assert.strictEqual(
      new ImageInfo.UnreadableImage(failed("malformed", "jpeg")).message,
      "The JPEG's header breaks the rules of its format"
    )
  })

  describe("from a stream", () => {
    it.effect("takes only what the header needs, then stops the stream", () =>
      Effect.gen(function* () {
        const pulled = yield* Ref.make(0)
        const stopped = yield* Ref.make(false)
        // A PNG whose image data never ends.
        const header = Samples.png(ihdr(640, 480)).subarray(0, 8 + 25)
        const endless = Stream.concat(
          pieces(bytes(header, u32be(0x7fff_ffff), ascii("IDAT")), 4),
          Stream.forever(Stream.make(new Uint8Array(4)))
        ).pipe(
          Stream.tap(() => Ref.update(pulled, (count) => count + 1)),
          Stream.ensuring(Ref.set(stopped, true))
        )
        assert.deepStrictEqual(yield* ImageInfo.fromStream(endless), image("png", 640, 480))
        // 41 bytes, in pieces of 4.
        assert.strictEqual(yield* Ref.get(pulled), 11)
        assert.isTrue(yield* Ref.get(stopped))
      })
    )

    it.effect("skips chunks it has no use for as they come", () =>
      Effect.gen(function* () {
        // EXIF after a megabyte of image data, streamed in 64 KiB pieces.
        const file = webp(
          vp8x(exifFlag, 640, 480),
          riffChunk("VP8 ", bytes([0x30, 0, 0, 0x9d, 0x01, 0x2a], u16le(640), u16le(480), new Uint8Array(1024 * 1024))),
          webpExif(tiff("II", 6))
        )
        assert.deepStrictEqual(yield* ofStream(file, 64 * 1024), image("webp", 480, 640, 6))
      })
    )

    it.effect("fails as the stream does", () =>
      Effect.gen(function* () {
        const failing = Stream.concat(pieces(FakeComfy.imageBytes.subarray(0, 20), 8), Stream.fail(new Broken()))
        const error = yield* Effect.flip(ImageInfo.fromStream(failing))
        assert.isTrue(Predicate.isTagged(error, "Broken"))
      })
    )
  })
})

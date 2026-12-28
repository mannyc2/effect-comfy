import { Fonts, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import { assert, describe, it, layer } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Array, Bytes, Effect, Layer, Option, Predicate, Result, String } from "effect"
import { Base64 } from "effect/encoding"
import { Samples } from "../../src/testing/index.ts"
import { viewOf } from "./samples.ts"

const text = (value: string) => new TextEncoder().encode(value)
const joined = (...parts: ReadonlyArray<Uint8Array | string>) =>
  Bytes.concat(Array.map(parts, (part) => (Predicate.isString(part) ? text(part) : part)))

/** A number in this many bytes, the largest first. */
const big = (value: number, size: number) =>
  Uint8Array.from({ length: size }, (_, at) => value >>> (8 * (size - at - 1)))
const little = (value: number, size: number) => Uint8Array.from({ length: size }, (_, at) => value >>> (8 * at))

const secret = "SECRET a fox at home"

/** What is left of a file, as text of one byte to a character. */
const left = (bytes: Uint8Array) => {
  const { data } = Option.getOrThrow(WorkflowView.picture(bytes))
  return new TextDecoder("latin1").decode(Result.getOrThrow(Base64.decode(data)))
}

const header = joined(big(64, 4), big(48, 4), Uint8Array.of(8, 2, 0, 0, 0))

const segment = (marker: number, ...data: ReadonlyArray<Uint8Array | string>) => {
  const all = joined(...data)
  return joined(Uint8Array.of(0xff, marker), big(all.length + 2, 2), all)
}

/** Exif data that says which way up the photo is, and a secret. */
const exif = (order: "II" | "MM") => {
  const number = order === "II" ? little : big
  const entry = (tag: number, type: number, count: number, value: Uint8Array) =>
    joined(number(tag, 2), number(type, 2), number(count, 4), value)
  return joined(
    `Exif\0\0${order}`,
    number(42, 2),
    number(8, 4),
    number(2, 2),
    entry(0x010e, 2, secret.length, number(38, 4)),
    entry(0x0112, 3, 1, joined(number(6, 2), number(0, 2))),
    number(0, 4),
    secret
  )
}

/** A quarter turn (6), as what is left of a photo says it. */
const turned = segment(
  0xe1,
  "Exif\0\0MM",
  big(42, 2),
  big(8, 4),
  big(1, 2),
  big(0x0112, 2),
  big(3, 2),
  big(1, 4),
  Uint8Array.of(0, 6, 0, 0),
  big(0, 4)
)

const jpegWith = (...added: ReadonlyArray<Uint8Array>) =>
  joined(
    Uint8Array.of(0xff, 0xd8),
    segment(0xe0, "JFIF\0", new Uint8Array(9)),
    ...added,
    segment(0xe2, "ICC_PROFILE\0", "colors"),
    segment(0xee, "Adobe", new Uint8Array(7)),
    segment(0xc0, Uint8Array.of(8), big(48, 2), big(64, 2), Uint8Array.of(1, 1, 0x11, 0)),
    // Compressed data with a byte of 255 in it, a marker that belongs to it, and a second scan.
    segment(0xda, new Uint8Array(6)),
    "first",
    Uint8Array.of(0xff, 0, 0xff, 0xd0),
    "scan",
    segment(0xc4, "a table"),
    segment(0xda, new Uint8Array(6)),
    "second scan",
    Uint8Array.of(0xff, 0xd9),
    secret
  )

const chunk = (type: string, data: Uint8Array) =>
  joined(type, little(data.length, 4), data, new Uint8Array(data.length % 2))
const webp = (flags: number, ...added: ReadonlyArray<Uint8Array>) => {
  const body = joined(
    "WEBP",
    chunk("VP8X", joined(Uint8Array.of(flags, 0, 0, 0), little(63, 3), little(47, 3))),
    chunk("ICCP", text("colors")),
    chunk("VP8 ", text("an odd one.")),
    ...added
  )
  return joined("RIFF", little(body.length, 4), body)
}

const blocks = (...data: ReadonlyArray<string>) =>
  joined(...Array.flatMap(data, (each) => [Uint8Array.of(each.length), each]), Uint8Array.of(0))
const extension = (label: number, ...data: ReadonlyArray<string>) => joined(Uint8Array.of(0x21, label), blocks(...data))
const gif = (...added: ReadonlyArray<Uint8Array>) =>
  joined(
    "GIF89a",
    little(64, 2),
    little(48, 2),
    // A table of four colors.
    Uint8Array.of(0x81, 0, 0),
    "rgbrgbrgbrgb",
    extension(0xff, "NETSCAPE2.0", "\u0001\0\0"),
    ...added,
    extension(0xf9, "\0\u0005\0\0"),
    // A frame with two colors of its own.
    Uint8Array.of(0x2c),
    new Uint8Array(8),
    Uint8Array.of(0x80),
    "rgbrgb",
    Uint8Array.of(2),
    blocks("the frame", "goes on"),
    Uint8Array.of(0x3b),
    ...added
  )

const box = (type: string, ...data: ReadonlyArray<Uint8Array | string>) => {
  const all = joined(...data)
  return joined(big(all.length + 8, 4), type, all)
}
const item = (id: number, type: string) =>
  box("infe", Uint8Array.of(2, 0, 0, 0), big(id, 2), big(0, 2), type, `${secret}\0`)

/**
 * An AVIF with its picture in `mdat` and part of it in `idat`, with secrets wherever one can be: in items that are no
 * picture, in names, in boxes nobody has heard of, and in data that nothing lists any more. One of the items has no
 * data, which its place says as if it had all there is.
 */
const avif = () => {
  const inside = `${secret}, inside`
  const kinds = ["av01", "Exif", "mime", "Exif", "grid"]
  const made = (at: number) => {
    const place = (id: number, method: number, from: number, length: number) =>
      joined(big(id, 2), big(method, 2), big(0, 2), big(1, 2), big(from, 4), big(length, 4))
    return joined(
      box("ftyp", "avif", big(0, 4)),
      box(
        "meta",
        big(0, 4),
        box("hdlr", big(0, 8), "pict", big(0, 12), `${secret}\0`),
        box("uuid", secret),
        box("iinf", big(0, 4), big(5, 2), ...Array.map([1, 2, 3, 4, 5], (id) => item(id, kinds[id - 1] ?? ""))),
        box("iprp", box("ipco", box("ispe", big(0, 4), big(64, 4), big(48, 4)), box("udes", secret))),
        box(
          "iloc",
          Uint8Array.of(1, 0, 0, 0, 0x44, 0),
          big(5, 2),
          place(1, 0, at, 11),
          place(2, 0, at + 11, secret.length),
          place(3, 1, 4, inside.length),
          place(4, 0, 0, 0),
          place(5, 1, 0, 4)
        ),
        box("idat", "grid", inside)
      ),
      box("uuid", secret),
      box("mdat", "the picture", secret, secret)
    )
  }
  // The places are in it by their number, which does not change how long it is.
  return made(made(0).length - 2 * secret.length - 11)
}

/** An AVIF that moves: three frames in two places, with a secret between these and in a track of words. */
const moving = () => {
  const track = (handler: string, places: ReadonlyArray<number>) =>
    box(
      "trak",
      box("tkhd", big(0, 4)),
      box("udta", secret),
      box(
        "mdia",
        box("hdlr", big(0, 8), handler, big(0, 12), `${secret}\0`),
        box(
          "minf",
          box(
            "stbl",
            box("stsz", big(0, 4), big(0, 4), big(3, 4), big(5, 4), big(4, 4), big(5, 4)),
            // Two frames in the first place, and one in the second.
            box("stsc", big(0, 4), big(2, 4), big(1, 4), big(2, 4), big(1, 4), big(2, 4), big(1, 4), big(1, 4)),
            box("stco", big(0, 4), big(places.length, 4), ...Array.map(places, (place) => big(place, 4))),
            box("cprt", secret)
          )
        )
      )
    )
  const made = (at: number) =>
    joined(
      box("ftyp", "avis", big(0, 4)),
      box("moov", box("mvhd", big(0, 4)), track("pict", [at, at + 9 + secret.length]), track("text", [at + 9, at + 9])),
      // Where the size is read from.
      box("ispe", big(0, 4), big(64, 4), big(48, 4)),
      box("mdat", "first two", secret, "third", secret)
    )
  return made(made(0).length - joined("first two", secret, "third", secret).length)
}

const files: ReadonlyArray<readonly [name: string, file: Uint8Array, bare: Uint8Array | undefined]> = [
  [
    "a PNG that ComfyUI saved",
    joined(
      Samples.png(
        Samples.pngChunk("IHDR", header),
        Samples.pngText("prompt", secret),
        Samples.pngChunk("eXIf", exif("MM")),
        Samples.pngChunk("comf", text(secret)),
        Samples.pngChunk("prVt", text(secret)),
        Samples.pngChunk("tRNS", text("clear")),
        Samples.pngChunk("IDAT", text("the picture"))
      ),
      secret
    ),
    Samples.png(
      Samples.pngChunk("IHDR", header),
      Samples.pngChunk("tRNS", text("clear")),
      Samples.pngChunk("IDAT", text("the picture"))
    )
  ],
  [
    "a WebP",
    webp(0x2c, chunk("EXIF", exif("II")), chunk("XMP ", text(secret)), chunk("mine", text(secret))),
    webp(0x20)
  ],
  [
    "a GIF",
    gif(extension(0xfe, secret), extension(0xff, "XMP DataXMP", secret), extension(0x01, "words", secret)),
    gif()
  ],
  // Nothing in it moves, so what is gone left its room empty.
  ["an AVIF", avif(), undefined]
]

describe("WorkflowView.picture", () => {
  it.each(files)("has the picture and nothing else of %s", (_, file, bare) => {
    const has = left(file)
    assert.notInclude(has, "SECRET")
    if (bare === undefined) {
      assert.strictEqual(has.length, file.length)
      assert.include(has, "mdatthe picture\0")
      assert.include(has, "idatgrid\0")
      assert.include(has, "ispe")
    } else {
      assert.strictEqual(has, new TextDecoder("latin1").decode(bare))
    }
  })

  it("has the frames of an AVIF that moves, and nothing between them", () => {
    const file = moving()
    const has = left(file)
    assert.notInclude(has, "SECRET")
    assert.strictEqual(has.length, file.length)
    assert.include(has, `mdatfirst two${String.repeat("\0", secret.length)}third\0`)
  })

  it("is none for an AVIF that says in an unknown way where its picture is", () => {
    const file = avif()
    // The version of the box with the places.
    const at = String.indexOf(new TextDecoder("latin1").decode(file), "iloc")
    assert.isTrue(
      Option.isNone(WorkflowView.picture(file.map((byte, index) => (index === Option.getOrThrow(at) + 4 ? 3 : byte))))
    )
  })

  it.each(["II", "MM"] as const)("has of a photo's data only which way up it is, with its numbers as %s", (order) => {
    const photo = jpegWith(
      segment(0xe1, exif(order)),
      segment(0xe1, "http://ns.adobe.com/xap/1.0/\0", secret),
      segment(0xed, secret),
      segment(0xe2, "MPF\0", secret),
      segment(0xfe, secret)
    )
    const has = left(photo)
    assert.notInclude(has, "SECRET")
    assert.strictEqual(has, new TextDecoder("latin1").decode(jpegWith(turned).slice(0, -secret.length)))
  })

  it("keeps how a photo is turned as Pillow reads it, and only when its Exif data says so", () => {
    const orientation = (start: string, type: number, count: number, value: Uint8Array) =>
      segment(
        0xe1,
        `Exif\0\0${start}`,
        big(8, 4),
        big(1, 2),
        big(0x0112, 2),
        big(type, 2),
        big(count, 4),
        value,
        big(0, 4)
      )
    const [short, long] = [joined(big(6, 2), big(0, 2)), big(6, 4)]
    const none = left(jpegWith())
    assert.strictEqual(left(jpegWith(orientation("MM\0*", 3, 1, short))), left(jpegWith(turned)))
    assert.strictEqual(left(jpegWith(orientation("MM\0*", 4, 1, long))), left(jpegWith(turned)))
    assert.strictEqual(left(jpegWith(orientation("XX\0*", 3, 1, short))), none, "no byte order")
    assert.strictEqual(left(jpegWith(orientation("MM\0\0", 3, 1, short))), none, "no TIFF data")
    assert.strictEqual(left(jpegWith(orientation("MM\0*", 3, 3, short))), none, "an offset to three values")
    assert.strictEqual(left(jpegWith(orientation("MM\0*", 2, 1, short))), none, "text")
  })

  it("leaves a file that is cut short as far as it goes", () => {
    const whole = [...Array.map(files, ([, file]) => file), moving(), jpegWith(segment(0xe1, exif("II")))]
    for (const file of whole) {
      for (let length = 0; length < file.length; length++) {
        const cut = WorkflowView.picture(file.subarray(0, length))
        assert.isTrue(Option.isNone(cut) || String.isString(cut.value.data))
      }
    }
  })
})

layer(Fonts.layer.pipe(Layer.provide(NodeServices.layer)))("a drawing with a picture that ComfyUI saved", (drawing) => {
  drawing.effect("has nothing of the workflow in the picture", () =>
    Effect.gen(function* () {
      const saved = Samples.png(Samples.pngChunk("IHDR", header), Samples.pngText("prompt", secret))
      const view = WorkflowView.withPictures(yield* viewOf(Samples.txt2imgEditor), {
        "9": Option.getOrThrow(WorkflowView.picture(saved))
      })
      const svg = yield* WorkflowImage.svg(view, { embed: false })
      const pictures = Array.fromIterable(String.matchAll(svg, /data:image\/png;base64,([\w+/=]+)/gu))
      assert.isNotEmpty(pictures)
      for (const [, data = ""] of pictures) {
        assert.notInclude(new TextDecoder("latin1").decode(Result.getOrThrow(Base64.decode(data))), "SECRET")
      }
    })
  )
})

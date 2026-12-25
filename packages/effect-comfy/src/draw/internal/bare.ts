/**
 * Picture files without what they say beside the picture. ComfyUI and other
 * tools write the prompt and the workflow in the files that they save, and
 * phones write where a photo was taken. An SVG holds the files of its pictures
 * whole, so all of that would go wherever the drawing goes.
 *
 * Each format has a list of what stays, so what is not known here goes too.
 */
import { Array, Bytes, Option, Record } from "effect"

const latin1 = new TextDecoder("latin1")
const utf8 = new TextEncoder()

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const textAt = (bytes: Uint8Array, at: number, length: number): string => latin1.decode(bytes.subarray(at, at + length))

// A whole number of this many bytes, with the largest first, and 0 past the end.
const uint = (bytes: Uint8Array, at: number, size: number): number =>
  Array.reduce(bytes.subarray(at, at + size), 0, (sum, byte) => sum * 256 + byte)

// The chunks that say how to draw a PNG, one that moves too. ComfyUI writes `tEXt` and `comf`.
const pngKept = [
  "IHDR",
  "PLTE",
  "tRNS",
  "IDAT",
  "acTL",
  "fcTL",
  "fdAT",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "cICP",
  "sBIT",
  "pHYs",
  "IEND"
]

const png = (bytes: Uint8Array): Uint8Array => {
  const view = viewOf(bytes)
  const kept = [bytes.subarray(0, 8)]
  let at = 8
  while (at + 8 <= bytes.length) {
    const type = textAt(bytes, at + 4, 4)
    // Its length, type, data and checksum.
    const end = at + 12 + view.getUint32(at)
    if (Array.contains(pngKept, type)) {
      kept.push(bytes.subarray(at, end))
    }
    at = type === "IEND" ? bytes.length : end
  }
  return Bytes.concat(kept)
}

// Which way up a photo is, from the Exif data of its file: 1 to 8, none where it does not say.
const orientationIn = (tiff: Uint8Array): Option.Option<number> => {
  const view = viewOf(tiff)
  if (tiff.length < 8) {
    return Option.none()
  }
  const isLittle = textAt(tiff, 0, 2) === "II"
  const first = view.getUint32(4, isLittle)
  if (first + 2 > tiff.length) {
    return Option.none()
  }
  const count = view.getUint16(first, isLittle)
  const entries = count === 0 ? [] : Array.makeBy(count, (index) => first + 2 + 12 * index)
  return Option.filter(
    Option.map(
      Array.findFirst(entries, (at) => at + 12 <= tiff.length && view.getUint16(at, isLittle) === 0x0112),
      (at) => view.getUint16(at + 8, isLittle)
    ),
    (value) => value >= 1 && value <= 8
  )
}

const exif = "Exif\0\0"

// Exif data with nothing but that.
const oriented = (value: number): Uint8Array =>
  Bytes.concat([
    Uint8Array.of(0xff, 0xe1, 0, 34),
    utf8.encode(`${exif}MM`),
    Uint8Array.of(0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0)
  ])

// The parts of a JPEG that programs add, `APP0` to `APP15` and comments. Of
// these a decoder needs the colors: `JFIF`, a color profile, and Adobe's.
const jpegAdded = (marker: number, data: Uint8Array): ReadonlyArray<Uint8Array> | undefined => {
  if (marker !== 0xfe && (marker < 0xe0 || marker > 0xef)) {
    return undefined
  }
  const starts = (text: string) => textAt(data, 4, text.length) === text
  if (
    (marker === 0xe0 && starts("JFIF\0")) ||
    (marker === 0xe2 && starts("ICC_PROFILE\0")) ||
    (marker === 0xee && starts("Adobe"))
  ) {
    return [data]
  }
  return marker === 0xe1 && starts(exif)
    ? Option.match(orientationIn(data.subarray(4 + exif.length)), {
        onNone: () => [],
        onSome: (value) => [oriented(value)]
      })
    : []
}

// Where the compressed data that starts at `at` ends: at the next marker that is not part of it.
const scanEnd = (bytes: Uint8Array, start: number): number => {
  let at = start
  while (at + 1 < bytes.length) {
    const next = bytes[at + 1] ?? 0
    if (bytes[at] === 0xff && next !== 0 && next !== 0xff && (next < 0xd0 || next > 0xd7)) {
      return at
    }
    at += 1
  }
  return bytes.length
}

const jpeg = (bytes: Uint8Array): Uint8Array => {
  const view = viewOf(bytes)
  const kept = [bytes.subarray(0, 2)]
  let at = 2
  while (at + 4 <= bytes.length) {
    const marker = bytes[at + 1] ?? 0
    if (bytes[at] !== 0xff || marker === 0xff) {
      // Padding before a marker.
      at += 1
    } else if (marker === 0xd9) {
      // A phone keeps more pictures after the end of the first.
      break
    } else {
      const end = at + 2 + view.getUint16(at + 2)
      const data = bytes.subarray(at, end)
      kept.push(...(jpegAdded(marker, data) ?? [data]))
      at = end
      if (marker === 0xda) {
        at = scanEnd(bytes, end)
        kept.push(bytes.subarray(end, at))
      }
    }
  }
  return Bytes.concat([...kept, Uint8Array.of(0xff, 0xd9)])
}

const webpKept = ["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]

const webp = (bytes: Uint8Array): Uint8Array => {
  const view = viewOf(bytes)
  const kept: Array<Uint8Array> = []
  let at = 12
  while (at + 8 <= bytes.length) {
    const type = textAt(bytes, at, 4)
    const length = view.getUint32(at + 4, true)
    // One of an odd length has a byte after it.
    const end = at + 8 + length + (length % 2)
    if (Array.contains(webpKept, type)) {
      const chunk = bytes.slice(at, end)
      if (type === "VP8X") {
        // It says that the file has Exif (8) and XMP (4) data.
        chunk[8] = (chunk[8] ?? 0) & ~0x0c
      }
      kept.push(chunk)
    }
    at = end
  }
  const body = Bytes.concat([utf8.encode("WEBP"), ...kept])
  const size = new Uint8Array(4)
  viewOf(size).setUint32(0, body.length, true)
  return Bytes.concat([utf8.encode("RIFF"), size, body])
}

// Where a GIF's list of blocks that starts at `at` ends: each says its length, and one of 0 is the last.
const blocksEnd = (bytes: Uint8Array, start: number): number => {
  let at = start
  let length = uint(bytes, at, 1)
  while (length !== 0) {
    at += 1 + length
    length = uint(bytes, at, 1)
  }
  return at + 1
}

// The size of the table of colors that these flags tell of.
const colorsSize = (flags: number): number => ((flags & 0x80) === 0 ? 0 : 3 * 2 ** ((flags & 7) + 1))

const gif = (bytes: Uint8Array): Uint8Array => {
  let at = 13 + colorsSize(bytes[10] ?? 0)
  const kept = [bytes.subarray(0, at)]
  while (at < bytes.length && (bytes[at] === 0x21 || bytes[at] === 0x2c)) {
    if (bytes[at] === 0x2c) {
      const end = blocksEnd(bytes, at + 11 + colorsSize(bytes[at + 9] ?? 0))
      kept.push(bytes.subarray(at, end))
      at = end
    } else {
      const end = blocksEnd(bytes, at + 2)
      const label = bytes[at + 1]
      // How long a frame stays, and how often all of them come by.
      if (label === 0xf9 || (label === 0xff && textAt(bytes, at + 3, 11) === "NETSCAPE2.0")) {
        kept.push(bytes.subarray(at, end))
      }
      at = end
    }
  }
  return Bytes.concat([...kept, Uint8Array.of(0x3b)])
}

/** A box of an AVIF: its type, where it starts, where what is in it starts, and where it ends. */
interface Box {
  readonly type: string
  readonly at: number
  readonly start: number
  readonly end: number
}

const boxesIn = (bytes: Uint8Array, start: number, end: number): ReadonlyArray<Box> => {
  const boxes: Array<Box> = []
  let at = start
  while (at + 8 <= end) {
    const short = uint(bytes, at, 4)
    // 1 says that a longer number comes after the type, and 0 that it is the last box.
    const [size, header] = short === 1 ? [uint(bytes, at + 8, 8), 16] : [short === 0 ? end - at : short, 8]
    const last = Math.min(at + Math.max(size, header), end)
    boxes.push({ type: textAt(bytes, at + 4, 4), at, start: at + header, end: last })
    at = last
  }
  return boxes
}

const boxOf = (boxes: ReadonlyArray<Box>, type: string): Option.Option<Box> =>
  Array.findFirst(boxes, (box) => box.type === type)

// What the items of an AVIF that are a picture, or put one together, are called. Others are `Exif` and `mime`.
const avifItems = ["av01", "grid", "iovl", "tmap", "iden"]

// The ids of its items that are something else.
const addedItems = (bytes: Uint8Array, { end, start }: Box): ReadonlyArray<number> => {
  const entries = boxesIn(bytes, start + (uint(bytes, start, 1) === 0 ? 6 : 8), end)
  return Array.flatMap(entries, (entry) => {
    const size = uint(bytes, entry.start, 1) === 3 ? 4 : 2
    return Array.contains(avifItems, textAt(bytes, entry.start + 6 + size, 4))
      ? []
      : [uint(bytes, entry.start + 4, size)]
  })
}

// Where the data of these items is, by its box with the places of all items.
const placesOf = (
  bytes: Uint8Array,
  { start }: Box,
  data: number,
  items: ReadonlyArray<number>
): ReadonlyArray<readonly [from: number, to: number]> => {
  const version = uint(bytes, start, 1)
  const sizes = uint(bytes, start + 4, 2)
  const [offsetSize, lengthSize, baseSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15]
  const indexSize = version === 0 ? 0 : sizes & 15
  const idSize = version < 2 ? 2 : 4
  let at = start + 6
  const next = (size: number): number => {
    at += size
    return uint(bytes, at - size, size)
  }
  const places: Array<readonly [from: number, to: number]> = []
  for (let left = next(idSize); left > 0 && at < bytes.length; left--) {
    const id = next(idSize)
    // Its places count from the start of the file, or from that of the box `idat`.
    const isInside = version > 0 && (next(2) & 15) === 1
    next(2)
    const base = next(baseSize) + (isInside ? data : 0)
    for (let extents = next(2); extents > 0 && at < bytes.length; extents--) {
      next(indexSize)
      const from = base + next(offsetSize)
      const length = next(lengthSize)
      if (Array.contains(items, id)) {
        // A length of 0 is all that comes after.
        places.push([from, length === 0 ? bytes.length : from + length])
      }
    }
  }
  return places
}

// The boxes of a file that have its pictures. Other programs add their own, and a phone the video beside a photo.
const avifKept = ["ftyp", "meta", "mdat", "moov", "moof"]

// In a file that moves each of these can say something of the pictures too.
const described = ["udta", "meta", "uuid"]
const movieBoxes = (bytes: Uint8Array, { end, start }: Box): ReadonlyArray<Box> =>
  Array.flatMap(boxesIn(bytes, start, end), (box) => (box.type === "trak" ? movieBoxes(bytes, box) : [box]))

// The data of what is no picture among the items that `meta` lists. None when it does not say where that is.
const addedPlaces = (
  bytes: Uint8Array,
  meta: Box
): Option.Option<ReadonlyArray<readonly [from: number, to: number]>> => {
  const parts = boxesIn(bytes, meta.start + 4, meta.end)
  const data = Option.match(boxOf(parts, "idat"), { onNone: () => 0, onSome: ({ start }) => start })
  return Option.map(
    Option.all([boxOf(parts, "iinf"), Option.filter(boxOf(parts, "iloc"), ({ start }) => uint(bytes, start, 1) <= 2)]),
    ([items, places]) => placesOf(bytes, places, data, addedItems(bytes, items))
  )
}

// The places in an AVIF are counted from its start, so what goes is made empty and nothing moves.
const avif = (bytes: Uint8Array): Option.Option<Uint8Array> => {
  const boxes = boxesIn(bytes, 0, bytes.length)
  const others = [
    ...Array.filter(boxes, ({ type }) => !Array.contains(avifKept, type)),
    ...Array.filter(
      Array.flatMap(boxes, (box) => (box.type === "moov" ? movieBoxes(bytes, box) : [])),
      ({ type }) => Array.contains(described, type)
    )
  ]
  const metas = Array.filter(boxes, ({ type }) => type === "meta")
  return Option.map(Option.all(Array.map(metas, (meta) => addedPlaces(bytes, meta))), (places) => {
    const emptied = bytes.slice()
    Array.forEach(others, ({ at, end, start }) => {
      emptied.set(utf8.encode("free"), at + 4)
      emptied.fill(0, start, end)
    })
    Array.forEach(Array.flatten(places), ([from, to]) => emptied.fill(0, from, to))
    return emptied
  })
}

const formats: Readonly<Record<string, (bytes: Uint8Array) => Option.Option<Uint8Array>>> = {
  "image/png": (bytes) => Option.some(png(bytes)),
  "image/jpeg": (bytes) => Option.some(jpeg(bytes)),
  "image/webp": (bytes) => Option.some(webp(bytes)),
  "image/gif": (bytes) => Option.some(gif(bytes)),
  "image/avif": (bytes) => avif(bytes)
}

/** The file of a picture of this type with nothing but the picture. None when it cannot tell what else is in it. */
export const bare = (mime: string, bytes: Uint8Array): Option.Option<Uint8Array> =>
  Option.flatMap(Record.get(formats, mime), (strip) => strip(bytes))

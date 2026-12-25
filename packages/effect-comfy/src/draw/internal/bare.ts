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

type Place = readonly [from: number, to: number]

// The boxes of an AVIF that say how to draw it, by the box they are in. A phone adds
// the video beside a photo, and other programs what they like.
const avifKept: Readonly<Record<string, ReadonlyArray<string>>> = {
  file: ["ftyp", "meta", "mdat", "moov"],
  meta: ["hdlr", "pitm", "iinf", "iref", "iprp", "iloc", "idat", "dinf", "grpl"],
  iprp: ["ipco", "ipma"],
  ipco: [
    "ispe",
    "pixi",
    "av1C",
    "colr",
    "pasp",
    "clap",
    "irot",
    "imir",
    "auxC",
    "a1op",
    "a1lx",
    "lsel",
    "clli",
    "mdcv"
  ],
  moov: ["mvhd", "trak"],
  trak: ["tkhd", "tref", "edts", "mdia"],
  mdia: ["mdhd", "hdlr", "minf"],
  minf: ["vmhd", "dinf", "stbl"],
  stbl: ["stsd", "stts", "ctts", "stsc", "stsz", "stco", "co64", "stss", "sdtp"]
}

// What the items of an AVIF that are a picture, or put one together, are called. Others are `Exif` and `mime`.
const avifItems = ["av01", "grid", "iovl", "tmap", "iden"]

/** An item that an AVIF lists: its id, whether it is a picture, and its box up to its name, which anyone can give it. */
const itemOf = (bytes: Uint8Array, entry: Box) => {
  const size = uint(bytes, entry.start, 1) === 3 ? 4 : 2
  const named = entry.start + 10 + size
  return {
    id: uint(bytes, entry.start + 4, size),
    isPicture: Array.contains(avifItems, textAt(bytes, named - 4, 4)),
    unnamed: [entry.at, named] as const
  }
}

const itemsIn = (bytes: Uint8Array, { end, start }: Box): ReadonlyArray<Box> =>
  boxesIn(bytes, start + (uint(bytes, start, 1) === 0 ? 6 : 8), end)

// Where the data of these items is, by the box with the places of all. None when it says so in another way.
const placesOf = (
  bytes: Uint8Array,
  { start }: Box,
  data: Option.Option<Box>,
  items: ReadonlyArray<number>
): Option.Option<ReadonlyArray<Place>> => {
  const version = uint(bytes, start, 1)
  if (version > 2) {
    return Option.none()
  }
  const sizes = uint(bytes, start + 4, 2)
  const [offsetSize, lengthSize, baseSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15]
  const indexSize = version === 0 ? 0 : sizes & 15
  const idSize = version < 2 ? 2 : 4
  let at = start + 6
  const next = (size: number): number => {
    at += size
    return uint(bytes, at - size, size)
  }
  const places: Array<Place> = []
  for (let left = next(idSize); left > 0 && at < bytes.length; left--) {
    const isKept = Array.contains(items, next(idSize))
    // Its places count from the start of the file, or from that of the box `idat`. A third way is from other items.
    const method = version === 0 ? 0 : next(2) & 15
    if (isKept && (method > 1 || (method === 1 && Option.isNone(data)))) {
      return Option.none()
    }
    const [first, last] = Option.match(method === 1 ? data : Option.none(), {
      onNone: () => [0, bytes.length] as const,
      onSome: (box) => [box.start, box.end] as const
    })
    next(2)
    const base = next(baseSize) + first
    for (let extents = next(2); extents > 0 && at < bytes.length; extents--) {
      next(indexSize)
      const from = base + next(offsetSize)
      const length = next(lengthSize)
      if (isKept) {
        // A length of 0 is all that comes after.
        places.push([from, length === 0 ? last : Math.min(from + length, last)])
      }
    }
  }
  return Option.some(places)
}

// Where the frames of an AVIF that moves are, by the tables of one of its tracks. None when it has them in another way.
const framesOf = (bytes: Uint8Array, tables: ReadonlyArray<Box>): Option.Option<ReadonlyArray<Place>> =>
  Option.map(
    Option.all([
      boxOf(tables, "stsz"),
      boxOf(tables, "stsc"),
      Option.orElse(boxOf(tables, "stco"), () => boxOf(tables, "co64"))
    ]),
    ([sizes, chunks, offsets]) => {
      const each = uint(bytes, sizes.start + 4, 4)
      const width = offsets.type === "stco" ? 4 : 8
      const count = Math.min(uint(bytes, offsets.start + 4, 4), Math.floor((offsets.end - offsets.start - 8) / width))
      const places: Array<Place> = []
      let run = chunks.start + 8
      let frame = 0
      for (let chunk = 1; chunk <= count; chunk++) {
        // How many frames a chunk has is told for the first of those that have as many.
        while (run + 24 <= chunks.end && uint(bytes, run + 12, 4) <= chunk) {
          run += 12
        }
        const frames = uint(bytes, run + 4, 4)
        const from = uint(bytes, offsets.start + 8 + width * (chunk - 1), width)
        let to = from + each * frames
        for (let left = each === 0 ? frames : 0; left > 0 && sizes.start + 12 + 4 * frame < sizes.end; left--) {
          to += uint(bytes, sizes.start + 12 + 4 * frame, 4)
          frame++
        }
        places.push([from, to])
      }
      return places
    }
  )

const isPictures = (bytes: Uint8Array, track: Box): boolean =>
  Option.exists(
    Option.flatMap(boxOf(boxesIn(bytes, track.start, track.end), "mdia"), ({ end, start }) =>
      boxOf(boxesIn(bytes, start, end), "hdlr")
    ),
    ({ start }) => Array.contains(["pict", "auxv", "vide"], textAt(bytes, start + 8, 4))
  )

// The places in an AVIF are counted from its start, so nothing moves: what stays is copied to where it was, into a
// file that is empty but for that. None when it does not say where its pictures are in a way that is known here.
const avif = (bytes: Uint8Array): Option.Option<Uint8Array> => {
  const bare = new Uint8Array(bytes.length)
  const keep = ([from, to]: Place) => bare.set(bytes.subarray(from, to), Math.min(from, bytes.length))
  const pictures: Array<Option.Option<ReadonlyArray<Place>>> = []
  const holders: Array<Box> = []

  const copy = (boxes: ReadonlyArray<Box>, inside: string): void => {
    const [items, places] = [boxOf(boxes, "iinf"), boxOf(boxes, "iloc")]
    if (inside === "meta") {
      pictures.push(
        Option.flatMap(Option.all([items, places]), ([listed, located]) =>
          placesOf(
            bytes,
            located,
            boxOf(boxes, "idat"),
            Array.map(
              Array.filter(
                Array.map(itemsIn(bytes, listed), (entry) => itemOf(bytes, entry)),
                ({ isPicture }) => isPicture
              ),
              ({ id }) => id
            )
          )
        )
      )
    }
    if (inside === "stbl") {
      pictures.push(framesOf(bytes, boxes))
    }
    for (const box of boxes) {
      const { at, end, start, type } = box
      keep([at, start])
      if (
        !Array.contains(
          Option.getOrElse(Record.get(avifKept, inside), () => []),
          type
        ) ||
        (type === "trak" && !isPictures(bytes, box))
      ) {
        bare.set(utf8.encode("free"), at + 4)
      } else if (type === "mdat" || type === "idat") {
        holders.push(box)
      } else if (type === "hdlr") {
        // After what it is for comes a name.
        keep([start, Math.min(start + 24, end)])
      } else if (type === "iinf") {
        const entries = itemsIn(bytes, box)
        keep([start, Option.match(Array.head(entries), { onNone: () => end, onSome: (entry) => entry.at })])
        Array.forEach(entries, (entry) => {
          const [from, to] = itemOf(bytes, entry).unnamed
          keep([from, Math.min(to, entry.end)])
        })
      } else if (Record.has(avifKept, type)) {
        // `meta` starts with its version.
        const first = type === "meta" ? start + 4 : start
        keep([start, first])
        copy(boxesIn(bytes, first, end), type)
      } else {
        keep([start, end])
      }
    }
  }

  copy(boxesIn(bytes, 0, bytes.length), "file")
  return Option.map(Option.all(pictures), (places) => {
    for (const [from, to] of Array.flatten(places)) {
      Array.forEach(holders, ({ end, start }) => {
        if (from < end && to > start) {
          keep([Math.max(from, start), Math.min(to, end)])
        }
      })
    }
    return bare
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

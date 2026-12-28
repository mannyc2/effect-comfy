/**
 * Rectangles of a picture: the one that holds the part, the one the model gets
 * to see, and pictures cut out and resized.
 *
 * @since 0.0.0
 */
import type { Matte, Picture, Region } from "./Picture.ts"

// Models work in blocks of this many pixels a side.
const BLOCK = 16

/**
 * The smallest rectangle that holds everything the matte takes, or nothing when
 * it takes nothing.
 *
 * @since 0.0.0
 * @category regions
 */
export const bounds = ({ data, height, width }: Matte): Region | undefined => {
  let left = width
  let right = -1
  let top = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    const start = y * width
    let from = 0
    while (from < width && data[start + from] === 0) {
      from++
    }
    if (from === width) {
      continue
    }
    let to = width - 1
    while (data[start + to] === 0) {
      to--
    }
    left = Math.min(left, from)
    right = Math.max(right, to)
    top = top === -1 ? y : top
    bottom = y
  }
  return right === -1 ? undefined : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/**
 * How much of the photo the model gets to see around a part.
 *
 * @since 0.0.0
 * @category models
 */
export interface Surroundings {
  /** Room on each side, as a share of the part's longer side. */
  readonly margin?: number
  /** The least width and height, in pixels of the picture. */
  readonly least?: number
}

/**
 * What the model gets to see: the part with room around it, inside the picture
 * and at most twice as long as wide.
 *
 * It is at least 1024 pixels a side where the picture has them, so that a small
 * part is drawn at the photo's own size instead of being enlarged afterwards.
 * Where the picture allows, both sides are whole blocks, so that a region that is
 * small enough goes to the model without being resized.
 *
 * Only a part that is itself longer than that makes a longer region: the part is
 * never cut off.
 *
 * @since 0.0.0
 * @category regions
 */
export const around = (
  part: Region,
  picture: { readonly width: number; readonly height: number },
  { least = 1024, margin = 0.35 }: Surroundings = {}
): Region => {
  const room = 2 * margin * Math.max(part.width, part.height)
  const wanted = Math.max(part.width + room, least)
  const tall = Math.max(part.height + room, least)
  const width = side(Math.max(wanted, tall / 2), picture.width)
  const height = side(Math.max(tall, wanted / 2), picture.height)
  // The edge of the picture may have cut one side, which makes the other too long.
  const across = Math.max(part.width, Math.min(width, 2 * height))
  const down = Math.max(part.height, Math.min(height, 2 * width))
  return {
    x: place(part.x + part.width / 2, across, picture.width),
    y: place(part.y + part.height / 2, down, picture.height),
    width: across,
    height: down
  }
}

const side = (wanted: number, most: number): number => Math.min(most, Math.ceil(wanted / BLOCK) * BLOCK)

// Where a side of this length starts when it is centred, moved to stay inside.
const place = (centre: number, length: number, most: number): number =>
  Math.max(0, Math.min(most - length, Math.round(centre - length / 2)))

/**
 * The size at which the model draws a region: about this many pixels, in whole
 * blocks, and never enlarged beyond the block the region ends in.
 *
 * @since 0.0.0
 * @category regions
 */
export const modelSize = (region: Region, pixels: number): { readonly width: number; readonly height: number } => {
  const scale = Math.min(1, Math.sqrt(pixels / (region.width * region.height)))
  const blocks = (length: number): number =>
    Math.max(1, scale === 1 ? Math.ceil(length / BLOCK) : Math.round((length * scale) / BLOCK)) * BLOCK
  return { width: blocks(region.width), height: blocks(region.height) }
}

/**
 * A region of a picture as a picture of its own.
 *
 * @since 0.0.0
 * @category pictures
 */
export const cut = (picture: Picture, region: Region): Picture => {
  const data = new Uint8ClampedArray(region.width * region.height * 4)
  copyRows(picture.data, data, picture.width, region, 4)
  return { width: region.width, height: region.height, data }
}

/**
 * A region of a matte as a matte of its own.
 *
 * @since 0.0.0
 * @category pictures
 */
export const cutMatte = (matte: Matte, region: Region): Matte => {
  const data = new Uint8Array(region.width * region.height)
  copyRows(matte.data, data, matte.width, region, 1)
  return { width: region.width, height: region.height, data }
}

const copyRows = (
  from: Uint8Array | Uint8ClampedArray,
  to: Uint8Array | Uint8ClampedArray,
  width: number,
  region: Region,
  channels: number
): void => {
  for (let y = 0; y < region.height; y++) {
    const start = ((region.y + y) * width + region.x) * channels
    to.set(from.subarray(start, start + region.width * channels), y * region.width * channels)
  }
}

/**
 * A picture at another size: each new pixel is the average of the area it covers
 * when the picture gets smaller, and a bicubic (Catmull-Rom) curve through its
 * neighbours when it gets larger.
 *
 * @since 0.0.0
 * @category pictures
 */
export const resize = (picture: Picture, width: number, height: number): Picture => {
  const data = new Uint8ClampedArray(width * height * 4)
  if (width === picture.width && height === picture.height) {
    data.set(picture.data)
    return { width, height, data }
  }
  const across = mix(picture.width, width)
  const rows = new Float32Array(width * picture.height * 4)
  for (let y = 0, to = 0; y < picture.height; y++) {
    const start = y * picture.width * 4
    for (let x = 0; x < width; x++, to += 4) {
      for (let at = x * across.count; at < (x + 1) * across.count; at++) {
        const from = start + across.pixel[at]! * 4
        const share = across.share[at]! * picture.data[from + 3]!
        // A pixel counts for as much as it is opaque, or the invisible black
        // around a cut-out product would darken its edge.
        rows[to] = rows[to]! + share * picture.data[from]!
        rows[to + 1] = rows[to + 1]! + share * picture.data[from + 1]!
        rows[to + 2] = rows[to + 2]! + share * picture.data[from + 2]!
        rows[to + 3] = rows[to + 3]! + share
      }
    }
  }
  const mixed = mixRows(rows, width * 4, picture.height, height)
  for (let at = 0; at < data.length; at += 4) {
    const alpha = mixed[at + 3]!
    if (alpha > 0) {
      data[at] = mixed[at]! / alpha
      data[at + 1] = mixed[at + 1]! / alpha
      data[at + 2] = mixed[at + 2]! / alpha
      data[at + 3] = alpha
    }
  }
  return { width, height, data }
}

/**
 * A matte at another size, made the way `resize` makes a picture.
 *
 * @since 0.0.0
 * @category pictures
 */
export const resizeMatte = (matte: Matte, width: number, height: number): Matte => {
  if (width === matte.width && height === matte.height) {
    return { width, height, data: Uint8Array.from(matte.data) }
  }
  const across = mix(matte.width, width)
  const rows = new Float32Array(width * matte.height)
  for (let y = 0, to = 0; y < matte.height; y++) {
    for (let x = 0; x < width; x++, to++) {
      for (let at = x * across.count; at < (x + 1) * across.count; at++) {
        rows[to] = rows[to]! + across.share[at]! * matte.data[y * matte.width + across.pixel[at]!]!
      }
    }
  }
  // Rounds and keeps within 0 to 255, which a plain Uint8Array does not.
  const data = Uint8ClampedArray.from(mixRows(rows, width, matte.height, height))
  return { width, height, data: new Uint8Array(data.buffer) }
}

// What each new pixel along one side is made of: `count` old pixels, and the
// share of each.
interface Mix {
  readonly count: number
  readonly pixel: Int32Array
  readonly share: Float32Array
}

const mix = (from: number, to: number): Mix => {
  const step = from / to
  const count = step > 1 ? Math.ceil(step) + 1 : 4
  const pixel = new Int32Array(to * count)
  const share = new Float32Array(to * count)
  for (let index = 0, at = 0; index < to; index++) {
    const middle = (index + 0.5) * step
    const first = step > 1 ? Math.floor(index * step) : Math.floor(middle - 0.5) - 1
    for (let tap = 0; tap < count; tap++, at++) {
      const old = first + tap
      pixel[at] = Math.max(0, Math.min(from - 1, old))
      share[at] =
        step > 1
          ? Math.max(0, Math.min(old + 1, (index + 1) * step) - Math.max(old, index * step)) / step
          : catmullRom(Math.abs(old + 0.5 - middle))
    }
  }
  return { count, pixel, share }
}

const catmullRom = (distance: number): number =>
  distance < 1
    ? 1 + distance * distance * (1.5 * distance - 2.5)
    : distance < 2
      ? 2 + distance * (distance * (2.5 - 0.5 * distance) - 4)
      : 0

const mixRows = (rows: Float32Array, length: number, from: number, to: number): Float32Array => {
  const down = mix(from, to)
  const mixed = new Float32Array(length * to)
  for (let y = 0, at = 0; y < to; y++) {
    for (let tap = 0; tap < down.count; tap++, at++) {
      const share = down.share[at]!
      const start = down.pixel[at]! * length
      for (let x = 0; x < length; x++) {
        mixed[y * length + x] = mixed[y * length + x]! + share * rows[start + x]!
      }
    }
  }
  return mixed
}

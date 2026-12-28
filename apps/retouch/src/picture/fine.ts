/**
 * The exact edge of a part in the full-size photo.
 *
 * @since 0.0.0
 */
import { type Plane, smoothed } from "./colour.ts"
import type { Matte, Picture, Region } from "./Picture.ts"
import { cut, resize } from "./region.ts"

/**
 * The matte of a region of the full-size photo, at full size, from the matte that
 * was found in the small one.
 *
 * The small matte says where the edge is to about a pixel of its own, which can be
 * five of the photo's. Within that strip each pixel is compared with the colour of
 * the part and the colour of what surrounds it, both taken from close by: how far it
 * has come from the one to the other is how much of it belongs to the part. So the
 * matte is as sharp or as soft as the photo is there. Where the two colours are
 * nearly the same, that says little, and the small matte's own edge stays.
 *
 * @since 0.0.0
 * @category pointing
 */
export const fine = (photo: Picture, matte: Matte, region: Region): Matte => {
  const scale = matte.width / photo.width
  // The region in the small matte, with some room, so that colours can be taken from
  // both sides of an edge that runs along the region's.
  const left = Math.max(0, Math.floor(region.x * scale) - ROOM)
  const top = Math.max(0, Math.floor(region.y * scale) - ROOM)
  const width = Math.min(matte.width, Math.ceil((region.x + region.width) * scale) + ROOM) - left
  const height = Math.min(matte.height, Math.ceil((region.y + region.height) * scale) + ROOM) - top
  const strip = smoothed(
    Float32Array.from({ length: width * height }, (_, at) => {
      const x = at % width
      return matte.data[(top + (at - x) / width) * matte.width + left + x]! / 255
    }),
    width,
    height
  )
  const around = {
    x: Math.round(left / scale),
    y: Math.round(top / scale),
    width: Math.min(photo.width, Math.round((left + width) / scale)) - Math.round(left / scale),
    height: Math.min(photo.height, Math.round((top + height) / scale)) - Math.round(top / scale)
  }
  const small = resize(cut(photo, around), width, height)
  const part = nearby(small, strip)
  const rest = nearby(
    small,
    strip.map((share) => 1 - share)
  )

  const columns = Array.from({ length: region.width }, (_, x) =>
    between((region.x + x + 0.5) * scale - left - 0.5, width)
  )
  // A plane of the small picture, read between its pixels.
  const read = (plane: Plane, row: Between, column: Between): number => {
    const above = row.first * width
    const below = row.second * width
    return mixed(
      mixed(plane[above + column.first]!, plane[above + column.second]!, column.share),
      mixed(plane[below + column.first]!, plane[below + column.second]!, column.share),
      row.share
    )
  }
  const data = new Uint8Array(region.width * region.height)
  for (let y = 0, at = 0; y < region.height; y++) {
    const row = between((region.y + y + 0.5) * scale - top - 0.5, height)
    for (let x = 0; x < region.width; x++, at++) {
      const column = columns[x]!
      const guess = read(strip, row, column)
      if (guess < 0.01 || guess > 0.99) {
        data[at] = guess > 0.5 ? 255 : 0
        continue
      }
      const pixel = ((region.y + y) * photo.width + region.x + x) * 4
      let way = 0
      let whole = 0
      for (let channel = 0; channel < 3; channel++) {
        const from = read(rest[channel]!, row, column)
        const to = read(part[channel]!, row, column)
        way += (photo.data[pixel + channel]! - from) * (to - from)
        whole += (to - from) ** 2
      }
      const share = (way + ALIKE * guess) / (whole + ALIKE)
      // At both borders of the strip the matte is what it is beyond them.
      const kept = Math.max(4 * guess - 3, Math.min(4 * guess, (share - 0.1) / 0.8))
      data[at] = Math.round(255 * Math.max(0, Math.min(1, kept)))
    }
  }
  return { width: region.width, height: region.height, data }
}

// How many pixels of the small picture around the region are looked at too.
const ROOM = 8

// Two colours whose squared distance is this are so alike that where a pixel lies
// between them counts no more than where the small matte has its edge.
const ALIKE = 400

// The colour of the part close to each pixel, or of what is around it, depending on
// the share of each pixel that is given. Pixels in the middle of the edge are a
// mixture of the two, and hardly count.
const nearby = ({ data, height, width }: Picture, share: Plane): ReadonlyArray<Plane> => {
  const weight = share.map((value) => value ** 3 + 1e-6)
  const spread = (plane: Plane): Plane => {
    let wide = plane
    for (let round = 0; round < 6; round++) {
      wide = smoothed(wide, width, height, true)
    }
    return wide
  }
  const total = spread(weight)
  return Array.from({ length: 3 }, (_, channel) =>
    spread(weight.map((value, at) => value * data[at * 4 + channel]!)).map((sum, at) => sum / total[at]!)
  )
}

// The two pixels that a place lies between, and how close it is to the second.
interface Between {
  readonly first: number
  readonly second: number
  readonly share: number
}

const between = (place: number, count: number): Between => {
  const inside = Math.max(0, Math.min(count - 1, place))
  const first = Math.floor(inside)
  return { first, second: Math.min(count - 1, first + 1), share: inside - first }
}

const mixed = (from: number, to: number, share: number): number => from + (to - from) * share

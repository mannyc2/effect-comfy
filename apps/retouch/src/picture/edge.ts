/**
 * Whether it shows that a part was laid into a photo.
 *
 * @since 0.0.0
 */
import type { Matte, Picture, Spot } from "./Picture.ts"
import { placesIn } from "./places.ts"

/**
 * The photo, the try as it came from the model, and the photo with the part of the try
 * laid in, all of one size.
 *
 * @since 0.0.0
 * @category models
 */
export interface Joined {
  readonly photo: Picture
  readonly tried: Picture
  readonly laid: Picture
  readonly matte: Matte
}

/**
 * The place along the part's edge where the join shows most, or `undefined` where none
 * is to be seen.
 *
 * An edge is nothing bad by itself: a black strap ends at green canvas. What gives a
 * join away is what neither picture has. That is a step in colour where both go on
 * evenly, or a thin rim between the two sides that is like neither of them, such as
 * what is left of the old colour. Both are looked for in the average over a short
 * stretch of the edge, as an eye does it, so that grain doesn't hide them or pass for
 * them.
 *
 * @since 0.0.0
 * @category measures
 */
export const edge = ({ laid, matte, photo, tried }: Joined): Spot | undefined => {
  const { height, width } = photo
  const unit = Math.max(1, Math.round(Math.max(width, height) / 1024))
  const cell = CELL * unit
  const columns = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const places = 2 * FAR * unit + 1
  const depth = places * DEPTH
  const sums = new Float64Array(columns * rows * depth)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x
      const away = matte.data[at]! < 128 ? undefined : outwards(matte, x, y, 2 * unit)
      if (away === undefined) {
        continue
      }
      const to = (Math.floor(y / cell) * columns + Math.floor(x / cell)) * depth
      for (let place = 0; place < places; place++) {
        const step = place - FAR * unit
        const column = Math.round(x + step * away[0])
        const row = Math.round(y + step * away[1])
        if (column < 0 || row < 0 || column >= width || row >= height) {
          continue
        }
        const from = row * width + column
        // Across a thin part lies its other edge, which has nothing to do with this one.
        if (Math.abs(step) >= NEAR * unit && matte.data[from]! >= 128 !== step < 0) {
          continue
        }
        const k = to + place * DEPTH
        sums[k] = sums[k]! + 1
        for (let channel = 0; channel < 3; channel++) {
          const own = photo.data[from * 4 + channel]!
          sums[k + 1 + channel] = sums[k + 1 + channel]! + own
          sums[k + 4 + channel] = sums[k + 4 + channel]! + tried.data[from * 4 + channel]!
          sums[k + 7 + channel] = sums[k + 7 + channel]! + laid.data[from * 4 + channel]!
          sums[k + 10] = sums[k + 10]! + own * own
        }
      }
    }
  }
  const values = new Float32Array(columns * rows)
  for (let at = 0; at < values.length; at++) {
    const shown = showing(sums.subarray(at * depth, (at + 1) * depth), unit)
    values[at] = shown > LEAST ? shown : 0
  }
  return placesIn({ columns, rows, values }, photo, { gap: 1, least: LEAST })[0]
}

// The edge is looked at in stretches of about this many pixels, for every 1,024 of the
// picture's longer side, and so are the distances from it: up to NEAR is the edge
// itself, and from there up to FAR are its two sides.
const CELL = 24
const NEAR = 3
const FAR = 6

// For each distance: how many pixels were counted, the sums of the colours of the photo,
// the try and the laid picture, and of the squares of the photo's.
const DEPTH = 11

// The least difference that an eye finds along an edge, in levels.
const LEAST = 3

// The way out of the part from a pixel at its edge, or nothing for any other pixel.
const outwards = (
  { data, width, height }: Matte,
  x: number,
  y: number,
  reach: number
): readonly [x: number, y: number] | undefined => {
  const at = y * width + x
  if (data[at - 1]! >= 128 && data[at + 1]! >= 128 && data[at - width]! >= 128 && data[at + width]! >= 128) {
    return undefined
  }
  let across = 0
  let down = 0
  for (let row = Math.max(0, y - reach); row <= Math.min(height - 1, y + reach); row++) {
    for (let column = Math.max(0, x - reach); column <= Math.min(width - 1, x + reach); column++) {
      across -= (column - x) * data[row * width + column]!
      down -= (row - y) * data[row * width + column]!
    }
  }
  const length = Math.hypot(across, down)
  return length === 0 ? undefined : [across / length, down / length]
}

type Colour = readonly [number, number, number]

const minus = (one: Colour, other: Colour): Colour => [one[0] - other[0], one[1] - other[1], one[2] - other[2]]

const along = (one: Colour, other: Colour): number => one[0] * other[0] + one[1] * other[1] + one[2] * other[2]

// How far a colour lies from everything between two others, for each channel.
const apart = (colour: Colour, one: Colour, other: Colour): number => {
  const way = minus(other, one)
  const from = minus(colour, one)
  const length = along(way, way)
  const share = length === 0 ? 0 : Math.min(1, Math.max(0, along(from, way) / length))
  const rest = minus(from, [way[0] * share, way[1] * share, way[2] * share])
  return Math.sqrt(along(rest, rest) / 3)
}

// Where the sums of each picture's colours begin.
const PHOTO = 1
const TRIED = 4
const LAID = 7

// How much of a join shows in a stretch of the edge, in levels.
const showing = (sums: Float64Array, unit: number): number => {
  // The average colour of a picture from one distance to another; below 0 is inside.
  const mean = (picture: number, from: number, to: number): Colour | undefined => {
    let count = 0
    const colour: [number, number, number] = [0, 0, 0]
    for (let place = from + FAR * unit; place <= to + FAR * unit; place++) {
      count += sums[place * DEPTH]!
      for (let channel = 0; channel < 3; channel++) {
        colour[channel] = colour[channel]! + sums[place * DEPTH + picture + channel]!
      }
    }
    return count < FEW * unit ? undefined : [colour[0] / count, colour[1] / count, colour[2] / count]
  }
  const sidesOf = (picture: number) => {
    const inside = mean(picture, -FAR * unit, -NEAR * unit)
    const outside = mean(picture, NEAR * unit, FAR * unit)
    return inside === undefined || outside === undefined ? undefined : { inside, outside }
  }
  const own = sidesOf(PHOTO)
  const drawn = sidesOf(TRIED)
  const both = sidesOf(LAID)
  if (own === undefined || drawn === undefined || both === undefined) {
    return 0
  }
  const step = apart(
    minus(both.inside, both.outside),
    minus(own.inside, own.outside),
    minus(drawn.inside, drawn.outside)
  )
  let rim = 0
  for (let place = 1 - NEAR * unit; place < NEAR * unit; place++) {
    const strays = (picture: number, { inside, outside }: { readonly inside: Colour; readonly outside: Colour }) => {
      const colour = mean(picture, place, place)
      return colour === undefined ? 0 : apart(colour, inside, outside)
    }
    rim = Math.max(rim, strays(LAID, both) - Math.max(strays(PHOTO, own), strays(TRIED, drawn)))
  }
  return Math.max(step, rim) - HIDDEN * grainOf(sums, unit)
}

// Fewer pixels of edge than this in a stretch say nothing.
const FEW = 8

// How much of the grain around it a join may differ by before it is seen.
const HIDDEN = 0.25

// How far the photo's pixels stray from their average just outside the part.
const grainOf = (sums: Float64Array, unit: number): number => {
  let strays = 0
  let count = 0
  for (let place = (FAR + NEAR) * unit; place <= 2 * FAR * unit; place++) {
    const k = place * DEPTH
    const pixels = sums[k]!
    if (pixels > 0) {
      count += pixels
      strays += sums[k + 10]! - (sums[k + 1]! ** 2 + sums[k + 2]! ** 2 + sums[k + 3]! ** 2) / pixels
    }
  }
  return count === 0 ? 0 : Math.sqrt(Math.max(0, strays) / (3 * count))
}

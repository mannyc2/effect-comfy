/**
 * How much of a part is still the thing in the photo, whatever colour it has now.
 *
 * @since 0.0.0
 */
import { extreme, type Plane, smoothed } from "./colour.ts"
import type { Matte, Picture, Spot } from "./Picture.ts"
import { placesIn } from "./places.ts"
import { resize, resizeMatte } from "./region.ts"

/**
 * How much of the photo's structure inside the part (edges, stitching, folds, print) is
 * still where it was, from 0 to 1, and the places where it isn't, the most noticeable
 * first.
 *
 * Only the directions of lines are compared, not how light or how strong they are, and
 * neither which of their sides is the lighter one: a white seam on tan leather is the
 * same seam when the leather has become black. A line may lie up to two pixels of the
 * model's further, and what is weaker than grain is left out. The outline of the part
 * doesn't count, since that is the photo's in any case once the try is laid in.
 *
 * @since 0.0.0
 * @category measures
 */
export const kept = (
  before: Picture,
  tried: Picture,
  matte: Matte
): { readonly share: number; readonly spots: ReadonlyArray<Spot> } => {
  const scale = Math.min(1, LONG / Math.max(before.width, before.height))
  const width = Math.max(1, Math.round(before.width * scale))
  const height = Math.max(1, Math.round(before.height * scale))
  const part = resizeMatte(matte, width, height)
  const inside = extreme(Float32Array.from(part.data), width, height, PLAY, "least")
  const one = linesOf(resize(before, width, height))
  const other = linesOf(resize(tried, width, height))
  const columns = Math.ceil(width / CELL)
  const rows = Math.ceil(height / CELL)
  const values = new Float32Array(columns * rows)
  let whole = 0
  let same = 0
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const pixels = pixelsIn(inside, width, height, column * CELL, row * CELL)
      if (pixels.length >= FEW) {
        const { agreement, strength } = compared(one, other, pixels)
        const share = Math.min(1, Math.max(0, (agreement - CHANCE) / (SURE - CHANCE)))
        whole += strength
        same += strength * share
        const lost = CONTRAST * strength * (1 - share)
        values[row * columns + column] = lost > LEAST ? lost : 0
      }
    }
  }
  return {
    share: whole === 0 ? 1 : same / whole,
    spots: placesIn({ columns, rows, values }, before, { gap: 1, least: NOTICED })
  }
}

// The longer side of the copies that are compared, and of the cells they are compared in.
const LONG = 1024
const CELL = 16

// Fewer pixels of the part than this say nothing about a cell.
const FEW = 24

// How many pixels a line may have moved.
const PLAY = 2

// How well the lines of two unrelated surfaces agree at best, and how well at least
// those of one surface in two colours do. Both were measured.
const CHANCE = 0.35
const SURE = 0.85

// A line that stands out by this many levels has a slope of about one over its cell.
const CONTRAST = 8

// How much of that must be gone for a cell to be shown, and for a place.
const LEAST = 12
const NOTICED = 40

// The direction of the line through each pixel, turned twice as far, so that a line has
// one direction and not two opposite ones. It is as long as the line is strong.
interface Lines {
  readonly width: number
  readonly across: Plane
  readonly down: Plane
  readonly strength: Plane
}

const linesOf = ({ data, height, width }: Picture): Lines => {
  const bare = new Float32Array(width * height)
  for (let at = 0; at < bare.length; at++) {
    bare[at] = 0.3 * data[at * 4]! + 0.59 * data[at * 4 + 1]! + 0.11 * data[at * 4 + 2]!
  }
  const light = smoothed(bare, width, height, true)
  const across = new Float32Array(bare.length)
  const down = new Float32Array(bare.length)
  const strength = new Float32Array(bare.length)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x
      const right = (light[at + 1]! - light[at - 1]!) / 2
      const below = (light[at + width]! - light[at - width]!) / 2
      const steep = Math.hypot(right, below)
      if (steep > 0) {
        across[at] = (right * right - below * below) / steep
        down[at] = (2 * right * below) / steep
        strength[at] = steep
      }
    }
  }
  return { width, across, down, strength }
}

// The pixels of a cell that lie well inside the part, and not at the picture's edge,
// where there is no room for play.
const pixelsIn = (inside: Plane, width: number, height: number, left: number, top: number): ReadonlyArray<number> => {
  const pixels: Array<number> = []
  for (let y = Math.max(PLAY, top); y < Math.min(height - PLAY, top + CELL); y++) {
    for (let x = Math.max(PLAY, left); x < Math.min(width - PLAY, left + CELL); x++) {
      if (inside[y * width + x]! > SURELY) {
        pixels.push(y * width + x)
      }
    }
  }
  return pixels
}

const SURELY = 250

// How well the lines at these pixels agree, from 0 to 1, when one picture is moved over
// the other to where they fit best, and how strong the photo's are.
const compared = (one: Lines, other: Lines, pixels: ReadonlyArray<number>) => {
  let energy = 0
  for (const at of pixels) {
    energy += one.strength[at]! ** 2
  }
  let agreement = 0
  for (let y = -PLAY; y <= PLAY; y++) {
    for (let x = -PLAY; x <= PLAY; x++) {
      const step = y * one.width + x
      let sum = 0
      let others = 0
      for (const at of pixels) {
        sum += one.across[at]! * other.across[at + step]! + one.down[at]! * other.down[at + step]!
        others += other.strength[at + step]! ** 2
      }
      agreement = Math.max(agreement, sum / Math.sqrt(energy * others + 1e-9))
    }
  }
  return { agreement, strength: Math.sqrt(energy / pixels.length) }
}

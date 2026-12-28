/**
 * What a model redrew besides the part.
 *
 * @since 0.0.0
 */
import { extreme, type Plane, smoothed } from "./colour.ts"
import type { Matte, Picture, Spot } from "./Picture.ts"
import { placesIn } from "./places.ts"
import { resize, resizeMatte } from "./region.ts"
import { usualShift } from "./shift.ts"

/**
 * The places outside the part where the try shows something else than the photo, such
 * as a shadow or a reflection that changed with the part, the most noticeable first.
 *
 * A model redraws every pixel, so all of them differ a little: colours are shifted,
 * grain is another grain, and an edge can lie a pixel further. None of that is
 * reported. The two are compared in a small copy, where grain is averaged away, after
 * the shift of the whole picture is taken off, and a colour only counts as different
 * when the other picture doesn't have it close by either.
 *
 * @since 0.0.0
 * @category measures
 */
export const elsewhere = (before: Picture, tried: Picture, matte: Matte): ReadonlyArray<Spot> => {
  const scale = Math.min(1, LONG / Math.max(before.width, before.height))
  const columns = Math.max(1, Math.round(before.width * scale))
  const rows = Math.max(1, Math.round(before.height * scale))
  const own = resize(before, columns, rows)
  const other = resize(tried, columns, rows)
  const part = resizeMatte(matte, columns, rows)
  const shift = usualShift(own, other, part)
  const gone = new Float32Array(columns * rows)
  const come = new Float32Array(columns * rows)
  for (let channel = 0; channel < 3; channel++) {
    const one = smoothed(planeOf(own, channel, 0), columns, rows)
    const two = smoothed(planeOf(other, channel, shift[channel]!.middle), columns, rows)
    addBeyond(gone, one, two, columns, rows)
    addBeyond(come, two, one, columns, rows)
  }
  const near = extreme(Float32Array.from(part.data), columns, rows, 2, "most")
  const busy = busyness(own, columns, rows)
  const values = new Float32Array(columns * rows)
  for (let at = 0; at < values.length; at++) {
    const different = Math.sqrt(Math.max(gone[at]!, come[at]!) / 3)
    // Right beside the part its colour has bled into both pictures.
    values[at] = near[at] === 0 && different > LEAST + BUSY * busy[at]! ? different : 0
  }
  return placesIn({ columns, rows, values }, before, { gap: 3, least: NOTICED, strong: STRONG })
}

// The longer side of the copies that are compared.
const LONG = 512

// The least difference that is one, in levels. Compression and the model's own coding
// leave up to about this much.
const LEAST = 4.5

// How much of the pattern around a cell is added to that: woven cloth is woven anew by
// the model, and nobody compares threads.
const BUSY = 0.5

// From this difference on a place stands out from weaker ones around it.
const STRONG = 16

// What a single cell would have to differ by to be noticed.
const NOTICED = 220

const planeOf = ({ data }: Picture, channel: number, shift: number): Plane => {
  const plane = new Float32Array(data.length / 4)
  for (let at = 0; at < plane.length; at++) {
    plane[at] = data[at * 4 + channel]! + shift
  }
  return plane
}

// Adds the square of how far each cell of `one` lies outside of what `two` has there
// and right around it.
const addBeyond = (sum: Float32Array, one: Plane, two: Plane, columns: number, rows: number): void => {
  const most = extreme(two, columns, rows, 1, "most")
  const least = extreme(two, columns, rows, 1, "least")
  for (let at = 0; at < sum.length; at++) {
    sum[at] = sum[at]! + Math.max(0, one[at]! - most[at]!, least[at]! - one[at]!) ** 2
  }
}

// How much each cell strays from the ones around it, on average close by.
const busyness = ({ data }: Picture, columns: number, rows: number): Plane => {
  const light = new Float32Array(columns * rows)
  for (let at = 0; at < light.length; at++) {
    light[at] = 0.3 * data[at * 4]! + 0.59 * data[at * 4 + 1]! + 0.11 * data[at * 4 + 2]!
  }
  const even = smoothed(light, columns, rows, true)
  const strays = light.map((value, at) => Math.abs(value - even[at]!))
  return smoothed(smoothed(strays, columns, rows, true), columns, rows, true)
}

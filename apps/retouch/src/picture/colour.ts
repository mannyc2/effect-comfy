/**
 * A picture as the eye sees it: lightness and two opponent colours, in which
 * equal distances look about equally different.
 *
 * @since 0.0.0
 */
import type { Picture } from "./Picture.ts"

/**
 * One number for each pixel, row by row.
 *
 * @since 0.0.0
 * @category models
 */
export type Plane = Float32Array

/**
 * Lightness from 0 to 100, green to red, and blue to yellow. This is OKLab, scaled
 * so that a difference of 1 is about the least that shows.
 *
 * @since 0.0.0
 * @category models
 */
export type Planes = readonly [lightness: Plane, redness: Plane, yellowness: Plane]

/**
 * The colours of a picture as the eye sees them.
 *
 * @since 0.0.0
 * @category colours
 */
export const seen = ({ data }: Picture): Planes => {
  const pixels = data.length / 4
  const lightness = new Float32Array(pixels)
  const redness = new Float32Array(pixels)
  const yellowness = new Float32Array(pixels)
  for (let at = 0; at < pixels; at++) {
    const red = LINEAR[data[at * 4]!]!
    const green = LINEAR[data[at * 4 + 1]!]!
    const blue = LINEAR[data[at * 4 + 2]!]!
    const long = cubeRoot(0.412_221_470_8 * red + 0.536_332_536_3 * green + 0.051_445_992_9 * blue)
    const middle = cubeRoot(0.211_903_498_2 * red + 0.680_699_545_1 * green + 0.107_396_956_6 * blue)
    const short = cubeRoot(0.088_302_461_9 * red + 0.281_718_837_6 * green + 0.629_978_700_5 * blue)
    lightness[at] = 100 * (0.210_454_255_3 * long + 0.793_617_785 * middle - 0.004_072_046_8 * short)
    redness[at] = 200 * (1.977_998_495_1 * long - 2.428_592_205 * middle + 0.450_593_709_9 * short)
    yellowness[at] = 200 * (0.025_904_037_1 * long + 0.782_771_766_2 * middle - 0.808_675_766 * short)
  }
  return [lightness, redness, yellowness]
}

// The light behind each of the 256 values a channel can have.
const LINEAR = Float32Array.from({ length: 256 }, (_, value) =>
  value <= 10 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4
)

// Cube roots of 0 to 1, read off a table, which is several times faster than
// Math.cbrt and close enough for telling colours apart.
const STEPS = 4096
const ROOTS = Float32Array.from({ length: STEPS + 2 }, (_, step) => Math.cbrt(step / STEPS))
const cubeRoot = (light: number): number => {
  const place = light * STEPS
  const step = Math.floor(place)
  return ROOTS[step]! + (ROOTS[step + 1]! - ROOTS[step]!) * (place - step)
}

/**
 * The same change made to each of the three planes.
 *
 * @since 0.0.0
 * @category colours
 */
export const eachPlane = (planes: Planes, change: (plane: Plane) => Plane): Planes => [
  change(planes[0]),
  change(planes[1]),
  change(planes[2])
]

/**
 * A plane smoothed with the weights 1 2 1, or 1 4 6 4 1 when it is wide, across
 * and down.
 *
 * @since 0.0.0
 * @category colours
 */
export const smoothed = (plane: Plane, width: number, height: number, wide = false): Plane => {
  const far = wide ? 1 / 16 : 0
  const near = 1 / 4
  const own = wide ? 6 / 16 : 1 / 2
  const across = new Float32Array(plane.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    const last = row + width - 1
    for (let at = row; at <= last; at++) {
      const left = Math.max(row, at - 1)
      const right = Math.min(last, at + 1)
      across[at] =
        own * plane[at]! +
        near * (plane[left]! + plane[right]!) +
        far * (plane[Math.max(row, at - 2)]! + plane[Math.min(last, at + 2)]!)
    }
  }
  const down = new Float32Array(plane.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    const above = Math.max(0, y - 1) * width
    const below = Math.min(height - 1, y + 1) * width
    const higher = Math.max(0, y - 2) * width
    const lower = Math.min(height - 1, y + 2) * width
    for (let x = 0; x < width; x++) {
      down[row + x] =
        own * across[row + x]! +
        near * (across[above + x]! + across[below + x]!) +
        far * (across[higher + x]! + across[lower + x]!)
    }
  }
  return down
}

/**
 * The most, or the least, of the values up to `reach` pixels from each, in a square.
 *
 * @since 0.0.0
 * @category colours
 */
export const extreme = (plane: Plane, width: number, height: number, reach: number, which: "most" | "least"): Plane => {
  // The least of all values is the most of all values turned around.
  const sign = which === "most" ? 1 : -1
  const along = (from: Plane, lines: number, line: number, length: number, step: number): Plane => {
    const to = new Float32Array(from.length)
    for (let n = 0; n < lines; n++) {
      for (let at = 0; at < length; at++) {
        const last = n * line + Math.min(length - 1, at + reach) * step
        let most = -Infinity
        for (let other = n * line + Math.max(0, at - reach) * step; other <= last; other += step) {
          const value = from[other]! * sign
          if (value > most) {
            most = value
          }
        }
        to[n * line + at * step] = most * sign
      }
    }
    return to
  }
  return along(along(plane, height, width, width, 1), width, 1, height, width)
}

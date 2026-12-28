/**
 * What a change did to a photo: outside the part, inside it, and at its edge.
 *
 * @since 0.0.0
 */
import type { Matte, Picture } from "./Picture.ts"

export { edge, type Joined } from "./edge.ts"
export { elsewhere } from "./elsewhere.ts"
export { kept } from "./kept.ts"

/**
 * What became of the pixels outside the part: how many there are, how many are no
 * longer the photo's own, and the most that any of their channels moved. `reach` is
 * how many pixels from the part the farthest of them lies. This compares bytes and
 * allows for nothing, so that what is said about the finished file is so.
 *
 * @since 0.0.0
 * @category models
 */
export interface Outside {
  readonly pixels: number
  readonly different: number
  readonly most: number
  readonly reach: number
}

/**
 * @since 0.0.0
 * @category measures
 */
export const outside = (before: Picture, after: Picture, matte: Matte): Outside => {
  let pixels = 0
  let different = 0
  let most = 0
  const strays: Array<number> = []
  for (let at = 0; at < matte.data.length; at++) {
    if (matte.data[at] !== 0) {
      continue
    }
    pixels++
    let apart = 0
    for (let channel = at * 4; channel < at * 4 + 4; channel++) {
      apart = Math.max(apart, Math.abs(before.data[channel]! - after.data[channel]!))
    }
    if (apart > 0) {
      different++
      most = Math.max(most, apart)
      strays.push(at)
    }
  }
  return { pixels, different, most, reach: strays.length === 0 ? 0 : farthest(strays, matte) }
}

/**
 * How many pixels of one picture are not those of another, and by how much at the most.
 *
 * @since 0.0.0
 * @category measures
 */
export const compared = (one: Picture, other: Picture): Omit<Outside, "reach"> => {
  let different = 0
  let most = 0
  for (let at = 0; at < one.data.length; at += 4) {
    let apart = 0
    for (let channel = at; channel < at + 4; channel++) {
      apart = Math.max(apart, Math.abs(one.data[channel]! - other.data[channel]!))
    }
    different += apart > 0 ? 1 : 0
    most = Math.max(most, apart)
  }
  return { pixels: one.data.length / 4, different, most }
}

// How far the farthest of some pixels lies from the part, to about a pixel: rows and columns count 1, diagonals 1.4.
const farthest = (strays: ReadonlyArray<number>, { data, height, width }: Matte): number => {
  const away = Float32Array.from(data, (value) => (value > 0 ? 0 : Infinity))
  const near = (at: number, x: number, y: number, byX: number, byY: number) => {
    const isInside = x + byX >= 0 && x + byX < width && y + byY >= 0 && y + byY < height
    return isInside ? away[at + byY * width + byX]! + (byX !== 0 && byY !== 0 ? Math.SQRT2 : 1) : Infinity
  }
  for (const way of [1, -1]) {
    for (let step = 0; step < away.length; step++) {
      const at = way === 1 ? step : away.length - 1 - step
      if (away[at]! > 0) {
        const x = at % width
        const y = (at - x) / width
        away[at] = Math.min(
          away[at]!,
          near(at, x, y, -way, 0),
          near(at, x, y, 0, -way),
          near(at, x, y, -way, -way),
          near(at, x, y, way, -way)
        )
      }
    }
  }
  let most = 0
  for (const at of strays) {
    most = Math.max(most, away[at]!)
  }
  return Math.round(most)
}

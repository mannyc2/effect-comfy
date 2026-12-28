/**
 * The edge of a part as lines, which stay sharp however far you zoom in.
 *
 * @since 0.0.0
 */
import { Array } from "effect"
import type { Matte } from "./Picture.ts"

// The value a pixel needs to belong to the part.
const LEVEL = 128

// Which sides of a square between four pixels the edge crosses, by which of its corners (top left 1, top
// right 2, bottom right 4, bottom left 8) are in the part. Sides: 0 top, 1 right, 2 bottom, 3 left. Each pair
// goes so that the part is on the right hand.
const crossings: ReadonlyArray<ReadonlyArray<readonly [from: number, to: number]>> = [
  [],
  [[3, 0]],
  [[0, 1]],
  [[3, 1]],
  [[1, 2]],
  [
    [3, 0],
    [1, 2]
  ],
  [[0, 2]],
  [[3, 2]],
  [[2, 3]],
  [[2, 0]],
  [
    [0, 1],
    [2, 3]
  ],
  [[2, 1]],
  [[1, 3]],
  [[1, 0]],
  [[0, 3]],
  []
]

// Each point moved toward the middle of its neighbours, which takes the steps out of a line of pixels.
const smoothed = (line: ReadonlyArray<number>): ReadonlyArray<number> => {
  const length = line.length
  return Array.map(
    line,
    (value, i) => value * 0.5 + line[(i + length - 2) % length]! * 0.25 + line[(i + 2) % length]! * 0.25
  )
}

// How far along from one pixel's middle to the next the edge crosses.
const between = (a: number, b: number) => (a === b ? 0.5 : (LEVEL - a) / (b - a))

/**
 * The closed lines around a part and around the holes in it, each a flat list of
 * x and y. `scale` is how many pixels of the photo one of the matte's stands for.
 * Lines shorter than `least` points are left out: they are specks.
 *
 * @since 0.0.0
 * @category outlines
 */
export const outlineOf = (matte: Matte, scale: number, least = 12): ReadonlyArray<ReadonlyArray<number>> => {
  const { data, height, width } = matte
  const wide = width + 2
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : data[y * width + x]!)
  // Where the edge crosses, by the side it crosses: twice the square's index, and one more for an upright side.
  const next = new Map<number, number>()
  const placeOf = new Map<number, readonly [x: number, y: number]>()
  const cell = (cx: number, cy: number) => (cy + 1) * wide + cx + 1
  const sideOf = (x: number, y: number, side: number): number =>
    side === 0
      ? cell(x, y) * 2
      : side === 2
        ? cell(x, y + 1) * 2
        : side === 3
          ? cell(x, y) * 2 + 1
          : cell(x + 1, y) * 2 + 1
  const place = (x: number, y: number, side: number): readonly [number, number] =>
    side === 0
      ? [x + between(at(x, y), at(x + 1, y)), y]
      : side === 2
        ? [x + between(at(x, y + 1), at(x + 1, y + 1)), y + 1]
        : side === 3
          ? [x, y + between(at(x, y), at(x, y + 1))]
          : [x + 1, y + between(at(x + 1, y), at(x + 1, y + 1))]
  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const corners =
        (at(x, y) >= LEVEL ? 1 : 0) |
        (at(x + 1, y) >= LEVEL ? 2 : 0) |
        (at(x + 1, y + 1) >= LEVEL ? 4 : 0) |
        (at(x, y + 1) >= LEVEL ? 8 : 0)
      for (const [from, to] of crossings[corners]!) {
        const start = sideOf(x, y, from)
        next.set(start, sideOf(x, y, to))
        placeOf.set(start, place(x, y, from))
      }
    }
  }
  const lines: Array<ReadonlyArray<number>> = []
  for (const first of placeOf.keys()) {
    const line: Array<number> = []
    let side: number | undefined = first
    while (side !== undefined && next.has(side)) {
      const [x, y] = placeOf.get(side)!
      line.push((x + 0.5) * scale, (y + 0.5) * scale)
      const following: number | undefined = next.get(side)
      next.delete(side)
      side = following
    }
    if (line.length >= least * 2) {
      lines.push(smoothed(smoothed(line)))
    }
  }
  return lines
}

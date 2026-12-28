/**
 * Differences between two pictures, gathered into places that a person can be shown.
 *
 * @since 0.0.0
 */
import type { Spot } from "./Picture.ts"

/**
 * How much differs in each cell of a picture, from 0 to 255, and 0 where nothing does.
 *
 * @since 0.0.0
 * @category models
 */
export interface Cells {
  readonly columns: number
  readonly rows: number
  readonly values: Float32Array
}

/**
 * What makes a place.
 *
 * - `gap`: cells no more than this apart are one place. A shadow on a rough wall falls
 *   apart into many cells.
 * - `least`: places that are noticed less than this are left out. It is what a single
 *   cell would have to differ by.
 * - `strong`: cells that differ by this much make places of their own, so that a small
 *   thing that vanished isn't lost in a large area that only got a little darker.
 *
 * @since 0.0.0
 * @category models
 */
export interface Noticing {
  readonly gap: number
  readonly least: number
  readonly strong?: number
}

/**
 * The separate places where something differs, in the pixels of a picture of the
 * given size, the most noticeable first. A place is noticed the more it differs and
 * the larger it is, though being four times as large only counts as much as differing
 * twice as much.
 *
 * @since 0.0.0
 * @category measures
 */
export const placesIn = (
  { columns, rows, values }: Cells,
  size: { readonly width: number; readonly height: number },
  { gap, least, strong = Infinity }: Noticing
): ReadonlyArray<Spot> => {
  const seen = new Uint8Array(values.length)
  const places: Array<Spot> = []
  const noticed: Array<number> = []
  // The cells up to `gap` from one that differ by at least `from` and are in no place yet.
  const around = (cell: number, from: number): ReadonlyArray<number> => {
    const found: Array<number> = []
    const x = cell % columns
    const y = (cell - x) / columns
    for (let row = Math.max(0, y - gap); row <= Math.min(rows - 1, y + gap); row++) {
      for (let column = Math.max(0, x - gap); column <= Math.min(columns - 1, x + gap); column++) {
        const other = row * columns + column
        if (seen[other] === 0 && values[other]! > 0 && values[other]! >= from) {
          seen[other] = 1
          found.push(other)
        }
      }
    }
    return found
  }
  for (const from of [strong, 0]) {
    for (let first = 0; first < values.length; first++) {
      if (seen[first] === 1 || values[first] === 0 || values[first]! < from) {
        continue
      }
      seen[first] = 1
      const cells = [first]
      for (const cell of cells) {
        cells.push(...around(cell, from))
      }
      // Weak cells beside a strong place are its rim, and no place of their own.
      for (const cell of from === 0 ? [] : cells) {
        around(cell, 0)
      }
      const { noticeable, spot } = spotOf(cells, { columns, rows, values }, size)
      if (noticeable >= least) {
        let to = places.length
        while (to > 0 && noticed[to - 1]! < noticeable) {
          to--
        }
        noticed.splice(to, 0, noticeable)
        places.splice(to, 0, spot)
      }
    }
  }
  return places
}

const spotOf = (
  cells: ReadonlyArray<number>,
  { columns, rows, values }: Cells,
  size: { readonly width: number; readonly height: number }
): { readonly noticeable: number; readonly spot: Spot } => {
  const across = size.width / columns
  const down = size.height / rows
  let [left, top, right, bottom, sum] = [columns, rows, 0, 0, 0]
  for (const cell of cells) {
    const column = cell % columns
    const row = (cell - column) / columns
    left = Math.min(left, column)
    right = Math.max(right, column + 1)
    top = Math.min(top, row)
    bottom = Math.max(bottom, row + 1)
    sum += values[cell]!
  }
  const x = Math.floor(left * across)
  const y = Math.floor(top * down)
  const strength = sum / cells.length
  return {
    noticeable: strength * Math.sqrt(cells.length),
    spot: {
      x,
      y,
      width: Math.min(size.width, Math.ceil(right * across)) - x,
      height: Math.min(size.height, Math.ceil(bottom * down)) - y,
      pixels: Math.round(cells.length * across * down),
      strength: Math.min(255, strength)
    }
  }
}

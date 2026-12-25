/** What a step of a guide adds to its file, which it shares with other steps. */
import { Array, Option, Order, String } from "effect"

/** The longest run of lines that two files have in common, in order: each by its place in both. */
export const common = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>
): ReadonlyArray<readonly [before: number, after: number]> => {
  // How many lines the rest of both files share, from each pair of places on.
  const table = Array.makeBy(before.length + 1, () => Array.makeBy(after.length + 1, () => 0))
  const at = (row: number, column: number): number =>
    Option.getOrElse(
      Option.flatMap(Array.get(table, row), (each) => Array.get(each, column)),
      () => 0
    )
  for (let row = before.length - 1; row >= 0; row--) {
    for (let column = after.length - 1; column >= 0; column--) {
      const cells = table[row]
      if (cells !== undefined) {
        cells[column] =
          before[row] === after[column]
            ? at(row + 1, column + 1) + 1
            : Order.max(Order.Number)(at(row + 1, column), at(row, column + 1))
      }
    }
  }
  const pairs: Array<readonly [number, number]> = []
  let row = 0
  let column = 0
  while (row < before.length && column < after.length) {
    if (before[row] === after[column]) {
      pairs.push([row, column])
      row++
      column++
    } else if (at(row + 1, column) >= at(row, column + 1)) {
      row++
    } else {
      column++
    }
  }
  return pairs
}

export interface Version {
  /** Which line each is: one that was there before keeps its number. */
  readonly rows: ReadonlyArray<number>
  /** The lines that are new, by their places. */
  readonly lit: ReadonlyArray<number>
}

/** The lines of a version that an earlier one doesn't have. */
const newIn = (before: ReadonlyArray<string>, lines: ReadonlyArray<string>): ReadonlyArray<number> => {
  const known = new Set(Array.map(common(before, lines), ([, place]) => place))
  const places = Array.filter(
    Array.map(lines, (_, place) => place),
    (place) => !known.has(place)
  )
  // An empty line alone is nothing to look at.
  return Array.filter(places, (place) => String.trim(lines[place] ?? "") !== "" || Array.contains(places, place - 1))
}

/**
 * Numbers the lines of each version of a file. A step can go back to an
 * earlier one and go on from there, so what is new in it is what the version
 * that is most like it doesn't have, whichever that is.
 */
export const versionsOf = (files: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<Version> => {
  let next = 0
  let before: { readonly lines: ReadonlyArray<string>; readonly rows: ReadonlyArray<number> } = { lines: [], rows: [] }
  return Array.map(files, (lines, index) => {
    const known = new Map(Array.map(common(before.lines, lines), ([one, other]) => [other, before.rows[one]] as const))
    const rows = Array.map(lines, (_, place) => known.get(place) ?? next++)
    before = { lines, rows }
    const news = Array.map(Array.reverse(Array.take(files, index)), (earlier) => newIn(earlier, lines))
    return {
      rows,
      lit: Option.getOrElse(
        Array.findFirst(news, (each) => Array.every(news, (other) => each.length <= other.length)),
        () => []
      )
    }
  })
}

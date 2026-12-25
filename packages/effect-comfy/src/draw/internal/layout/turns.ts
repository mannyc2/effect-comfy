/**
 * What leads the wires from one row of a layout to the next: which of them run
 * down nearest to a column, and in what order they run level between the rows, so
 * that they are beside each other and cross little.
 */
import { Array, type Order } from "effect"
import type { Bend } from "../../WorkflowView.ts"
import { at } from "../lists.ts"
import { left, right } from "./graph.ts"

/**
 * How far from a column the first wire runs down beside it, how far apart those
 * are, and how close to its turn a wire starts to turn.
 */
export const spaces = { first: 14, step: 7, turn: 16 }

/** Runs level from one place to another, unless they are too close to turn. */
export const level = (from: number, to: number, y: number): ReadonlyArray<Bend> => {
  const [side, angle] = to > from ? [1, right] : [-1, left]
  return Math.abs(to - from) > 40
    ? [
        { x: from + side * spaces.turn, y, angle },
        { x: to - side * spaces.turn, y, angle }
      ]
    : []
}

/** The wires of one output between two rows: where they come from above, and where they go on below. */
export interface Run {
  readonly source: string
  readonly above: Set<number>
  readonly below: Set<number>
}

const countWithin = (all: ReadonlySet<number>, [start, end]: readonly [start: number, end: number]): number => {
  let count = 0
  for (const x of all) {
    count += x > start && x < end ? 1 : 0
  }
  return count
}

/**
 * The runs from top to bottom, in an order in which few cross: each goes where it
 * crosses the others least, over and over.
 */
export const untangled = (runs: ReadonlyArray<Run>): ReadonlyArray<Run> => {
  const spans = new Map(
    Array.map(runs, (run) => {
      const all = [...run.above, ...run.below]
      return [run, [Math.min(...all), Math.max(...all)] as const] as const
    })
  )
  const spanOf = (run: Run) => spans.get(run) ?? ([0, 0] as const)
  const crossings = (upper: Run, lower: Run): number =>
    countWithin(upper.below, spanOf(lower)) + countWithin(lower.above, spanOf(upper))
  const order = [...runs]
  for (let round = 0; round < 3; round += 1) {
    for (const run of runs) {
      const others = Array.filter(order, (each) => each !== run)
      let [cost, best, least] = [0, 0, 0]
      for (const [index, each] of others.entries()) {
        cost += crossings(each, run) - crossings(run, each)
        if (cost < least) {
          ;[best, least] = [index + 1, cost]
        }
      }
      order.splice(0, order.length, ...Array.take(others, best), run, ...Array.drop(others, best))
    }
  }
  return order
}

/** The outputs whose wires run down beside each column, the nearest to it first. */
export const besideColumns = (
  count: number,
  ends: ReadonlyArray<readonly [column: number, source: string, y: number]>,
  order: Order.Order<number>
): ReadonlyArray<ReadonlyArray<string>> => {
  const known = Array.makeBy(count, () => new Map<string, number>())
  for (const [column, source, y] of ends) {
    const own = at(known, column)
    own?.set(source, Math.max(own.get(source) ?? -Infinity, y))
  }
  return Array.map(known, (own) =>
    Array.map(
      Array.sortWith(Array.fromIterable(own), ([, y]) => y, order),
      ([source]) => source
    )
  )
}

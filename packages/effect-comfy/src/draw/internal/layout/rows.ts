/**
 * Cuts the columns of a long workflow into rows below each other, as text is cut
 * into lines, and leads the wires from one row to the next between them.
 */
import { Array, Order as Ordering } from "effect"
import type { Bend } from "../../WorkflowView.ts"
import { at, largest } from "../lists.ts"
import { down, lane, type Part, type Plan, placeOf, shifted, spacing, widest, type Wire, wiresAmong } from "./graph.ts"
import { type Order, place, type Placed } from "./place.ts"
import { besideColumns, level, type Run, spaces, untangled } from "./turns.ts"

// A way to end some rows before a column: what it costs, and the columns that
// the rows start with.
interface Cut {
  readonly cost: number
  readonly starts: ReadonlyArray<number>
}

// The columns that each of `count` rows starts with, where the rows are about as
// long as each other and few wires go on from one to the next.
const cutsOf = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  columnOf: ReadonlyMap<Part, number>,
  count: number
): ReadonlyArray<number> => {
  const ends = Array.scan(columns, 0, (x, column) => x + widest(column) + spacing.column)
  const passing = Array.map(columns, () => new Set<string>())
  for (const { from, source, to } of wires) {
    for (let index = (columnOf.get(from) ?? 0) + 1; index <= (columnOf.get(to) ?? 0); index += 1) {
      at(passing, index)?.add(source)
    }
  }
  const even = (ends.at(-1) ?? 0) / count
  const cut = (before: ReadonlyArray<Cut>, end: number): Cut =>
    Array.reduce(Array.take(before, end), { cost: Infinity, starts: [] }, (best: Cut, { cost, starts }, start) => {
      const length = (at(ends, end) ?? 0) - (at(ends, start) ?? 0) - spacing.column
      const crossing = start === 0 ? 0 : (at(passing, start)?.size ?? 0) / 2
      const own = cost + Math.max(0, 6 * (length / even - 1)) ** 2 + crossing
      return own < best.cost ? { cost: own, starts: [...starts, start] } : best
    })
  let best: ReadonlyArray<Cut> = Array.map(ends, (_, end) => ({ cost: end === 0 ? 0 : Infinity, starts: [] }))
  for (let row = 0; row < count; row += 1) {
    best = Array.map(best, (_, end) => cut(best, end))
  }
  return best.at(-1)?.starts ?? [0]
}

interface Row {
  readonly start: number
  readonly plan: Placed
  readonly top: number
  readonly bottom: number
}

/** The parts of a row in their columns, each from the top down. */
export type Columns = ReadonlyArray<ReadonlyArray<Part>>

const indexed = (columns: Columns): ReadonlyMap<Part, number> =>
  new Map(Array.flatMap(columns, (column, index) => Array.map(column, (part) => [part, index] as const)))

/** These columns in so many rows, or in one when there are too few for more. */
export const inRows = (columns: Columns, wires: ReadonlyArray<Wire>, count: number): ReadonlyArray<Columns> => {
  if (count === 1 || columns.length < 2 * count) {
    return [columns]
  }
  const starts = cutsOf(columns, wires, indexed(columns), count)
  return Array.map(starts, (start, index) => columns.slice(start, at(starts, index + 1)))
}

/** Places the parts of these rows, in this order in each column or in the one that wires cross least in. */
export const placeRows = (given: ReadonlyArray<Columns>, wires: ReadonlyArray<Wire>, order: Order): Plan => {
  const columns = Array.flatten(given)
  if (given.length === 1) {
    return place(columns, wires, order)([])
  }
  const columnOf = indexed(columns)
  const starts = Array.dropRight(
    Array.scan(given, 0, (start, row) => start + row.length),
    1
  )
  const rowOf = (part: Part): number => Array.filter(starts, (start) => start <= (columnOf.get(part) ?? 0)).length - 1
  const across = Array.filter(wires, ({ from, to }) => rowOf(from) !== rowOf(to))
  const columnIn = (part: Part): number => columnOf.get(part) ?? 0
  const placing = Array.map(given, (row) => place(row, wiresAmong(Array.flatten(row), wires), order))
  const plansWith = (space: ReadonlyArray<number>) =>
    Array.map(Array.zip(starts, placing), ([start, placeWith]) => placeWith(space.slice(start)))
  // The order in a column does not change with the space beside it.
  const drafts = plansWith([])
  const yOf = (part: Part): number => {
    const draft = at(drafts, rowOf(part))
    return draft === undefined ? 0 : placeOf(draft, part).y
  }
  // A wire that leaves higher up runs down further out, and one that ends lower
  // down comes from further out, so that those of one column do not cross.
  const leaving = besideColumns(
    columns.length,
    Array.map(across, ({ from, out, source }) => [columnIn(from), source, yOf(from) + out] as const),
    Ordering.flip(Ordering.Number)
  )
  const arriving = besideColumns(
    columns.length,
    Array.map(across, ({ into, source, to }) => [columnIn(to), source, yOf(to) + into] as const),
    Ordering.Number
  )
  const plans = plansWith(
    Array.map(leaving, (own, index) => (own.length + (at(arriving, index + 1)?.length ?? 0)) * spaces.step)
  )
  const spanOf = (part: Part) => {
    const row = rowOf(part)
    return at(at(plans, row)?.columns ?? [], columnIn(part) - (at(starts, row) ?? 0)) ?? { x: 0, width: part.width }
  }
  const outOf = ({ from, source }: Wire): number => {
    const { width, x } = spanOf(from)
    return x + width + spaces.first + (at(leaving, columnIn(from))?.indexOf(source) ?? 0) * spaces.step
  }
  const intoOf = ({ source, to }: Wire): number =>
    spanOf(to).x - spaces.first - (at(arriving, columnIn(to))?.indexOf(source) ?? 0) * spaces.step
  // The wires below each row, from the top down. One that skips a row goes past it
  // on the left, further out than what comes into it there.
  const skips = Array.map(starts, () => new Map<string, number>())
  const lanes: Array<ReadonlyArray<string>> = []
  for (const row of Array.drop(starts.keys(), 1)) {
    const above = row - 1
    const runs = new Map<string, Run>()
    for (const wire of across) {
      const [first, last] = [rowOf(wire.from), rowOf(wire.to)]
      if (first <= above && last > above) {
        const run = runs.get(wire.source) ?? { source: wire.source, above: new Set(), below: new Set() }
        run.above.add(first === above ? outOf(wire) : (at(skips, above)?.get(wire.source) ?? 0))
        run.below.add(last === row ? intoOf(wire) : -Infinity)
        runs.set(wire.source, run)
      }
    }
    // What goes on below the next row, the highest the furthest out.
    const below = untangled(Array.fromIterable(runs.values()))
    lanes.push(Array.map(below, ({ source }) => source))
    const on = Array.reverse(Array.filter(below, (run) => run.below.has(-Infinity)))
    const near = spaces.first + (at(arriving, at(starts, row) ?? 0)?.length ?? 0) * spaces.step
    for (const [index, { source }] of on.entries()) {
      at(skips, row)?.set(source, -near - index * lane.height)
    }
  }
  const [, rows] = Array.mapAccum(Array.zip(starts, plans), 0, (top, [start, plan], index): readonly [number, Row] => {
    const bottom = top + plan.height
    return [bottom + spacing.row + (at(lanes, index)?.length ?? 0) * lane.height, { start, plan, top, bottom }]
  })
  const moved = Array.map(rows, ({ plan, top }) => shifted(plan, { x: 0, y: top }))
  const places = new Map(Array.flatMap(moved, (plan) => Array.fromIterable(plan.places)))
  const laneOf = (row: number, source: string): number =>
    (at(rows, row)?.bottom ?? 0) + spacing.row / 2 + Math.max(0, at(lanes, row)?.indexOf(source) ?? 0) * lane.height
  const wayAcross = (wire: Wire): ReadonlyArray<Bend> => {
    const [first, last] = [rowOf(wire.from), rowOf(wire.to)]
    const [out, into] = [outOf(wire), intoOf(wire)]
    const [startY, endY] = [placeOf({ places }, wire.from).y + wire.out, placeOf({ places }, wire.to).y + wire.into]
    const [bottom, top] = [at(rows, first)?.bottom ?? 0, at(rows, last)?.top ?? 0]
    const [firstLane, lastLane] = [laneOf(first, wire.source), laneOf(last - 1, wire.source)]
    const passed = Array.map(Array.range(first + 1, last), (row) => ({
      x: row === last ? into : (at(skips, row)?.get(wire.source) ?? 0),
      above: laneOf(row - 1, wire.source),
      below: row === last ? undefined : laneOf(row, wire.source)
    }))
    let x = out
    const between = Array.flatMap(passed, ({ above, below, x: next }): ReadonlyArray<Bend> => {
      const way = [
        ...level(x, next, above),
        ...(below === undefined
          ? []
          : [
              { x: next, y: above + spaces.turn, angle: down },
              { x: next, y: below - spaces.turn, angle: down }
            ])
      ]
      x = next
      return way
    })
    return [
      { x: out, y: Math.min(firstLane - 8, startY + 22), angle: down },
      ...(bottom - startY > 60 ? [{ x: out, y: bottom, angle: down }] : []),
      ...between,
      ...(endY - top > 60 ? [{ x: into, y: top, angle: down }] : []),
      { x: into, y: Math.max(lastLane + 8, endY - 22), angle: down }
    ]
  }
  return {
    width: largest(plans, 0, ({ width }) => width),
    height: largest(rows, 0, ({ bottom }) => bottom),
    places,
    ways: new Map([
      ...Array.flatMap(moved, (plan) => Array.fromIterable(plan.ways)),
      ...Array.map(across, (wire) => [wire.name, wayAcross(wire)] as const)
    ])
  }
}

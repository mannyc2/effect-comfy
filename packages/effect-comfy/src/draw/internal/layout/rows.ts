/**
 * Cuts the columns of a long workflow into rows below each other, as text is cut
 * into lines, and leads the wires from one row to the next between them.
 */
import { Array } from "effect"
import type { Bend, Point } from "../../WorkflowView.ts"
import { at, largest } from "../lists.ts"
import {
  down,
  lane,
  left,
  type Nudges,
  type Part,
  type Plan,
  placeOf,
  right,
  shifted,
  spacing,
  widest,
  type Wire,
  wiresAmong
} from "./graph.ts"
import { type Columns, place } from "./place.ts"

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
  readonly plan: Columns
  readonly top: number
  readonly bottom: number
  // The place in the space below it of the wires of each output that run there.
  readonly lanes: ReadonlyMap<string, number>
}

// How far from a column a wire runs down beside it, and from the rows at their
// left, and how close to its turn it starts to turn.
const beside = 14
const margin = 20
const turn = 16

const laneAt = ({ bottom, lanes }: Row, source: string): number =>
  bottom + spacing.row / 2 + (lanes.get(source) ?? 0) * lane.height

// Runs level from one place to another, unless they are too close to turn.
const level = (from: number, to: number, y: number): ReadonlyArray<Bend> => {
  const [side, angle] = to > from ? [1, right] : [-1, left]
  return Math.abs(to - from) > 40
    ? [
        { x: from + side * turn, y, angle },
        { x: to - side * turn, y, angle }
      ]
    : []
}

const wayAcross = (
  wire: Wire,
  { from, to, rows }: { readonly from: Row; readonly to: Row; readonly rows: ReadonlyArray<Row> },
  { columnOf, places }: { readonly columnOf: ReadonlyMap<Part, number>; readonly places: ReadonlyMap<Part, Point> }
): ReadonlyArray<Bend> => {
  const off = beside + ((from.lanes.get(wire.source) ?? 0) % 4) * 7
  const spanOf = (part: Part, row: Row) =>
    at(row.plan.columns, (columnOf.get(part) ?? 0) - row.start) ?? { x: 0, width: part.width }
  const [first, last] = [spanOf(wire.from, from), spanOf(wire.to, to)]
  const [out, into] = [first.x + first.width + off, last.x - off]
  const [startY, endY] = [placeOf({ places }, wire.from).y + wire.out, placeOf({ places }, wire.to).y + wire.into]
  const above = at(rows, rows.indexOf(to) - 1) ?? from
  const [firstLane, lastLane] = [laneAt(from, wire.source), laneAt(above, wire.source)]
  // One that skips a row goes past it on the left.
  const skipping = -margin - (from.lanes.get(wire.source) ?? 0) * lane.height
  return [
    { x: out, y: Math.min(firstLane - 8, startY + 22), angle: down },
    ...(from.bottom - startY > 60 ? [{ x: out, y: from.bottom, angle: down }] : []),
    ...(above === from
      ? level(out, into, firstLane)
      : [
          ...level(out, skipping, firstLane),
          { x: skipping, y: firstLane + turn, angle: down },
          { x: skipping, y: lastLane - turn, angle: down },
          ...level(skipping, into, lastLane)
        ]),
    ...(endY - to.top > 60 ? [{ x: into, y: to.top, angle: down }] : []),
    { x: into, y: Math.max(lastLane + 8, endY - 22), angle: down }
  ]
}

/** Whether there are enough columns for so many rows. */
export const canCut = (columns: ReadonlyArray<ReadonlyArray<Part>>, count: number): boolean =>
  count === 1 || columns.length >= 2 * count

/** Places the parts of these columns in so many rows, or in one when there are too few for more. */
export const placeRows = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  { count, nudges }: { readonly count: number; readonly nudges: Nudges }
): Plan => {
  if (count === 1 || !canCut(columns, count)) {
    return place(columns, wires, nudges)
  }
  const columnOf = new Map(
    Array.flatMap(columns, (column, index) => Array.map(column, (part) => [part, index] as const))
  )
  const starts = cutsOf(columns, wires, columnOf, count)
  const rowOf = (part: Part): number => Array.filter(starts, (start) => start <= (columnOf.get(part) ?? 0)).length - 1
  const across = Array.filter(wires, ({ from, to }) => rowOf(from) !== rowOf(to))
  const [, rows] = Array.mapAccum(starts, 0, (top, start, index): readonly [number, Row] => {
    const own = columns.slice(start, at(starts, index + 1))
    const plan = place(own, wiresAmong(Array.flatten(own), wires), nudges)
    const sources = Array.dedupe(
      Array.map(
        Array.filter(across, ({ from, to }) => rowOf(from) === index || rowOf(to) === index + 1),
        ({ source }) => source
      )
    )
    const bottom = top + plan.height
    const lanes = new Map(Array.map(sources, (source, order) => [source, order] as const))
    return [bottom + spacing.row + lanes.size * lane.height, { start, plan, top, bottom, lanes }]
  })
  const plans = Array.map(rows, ({ plan, top }) => shifted(plan, { x: 0, y: top }))
  const places = new Map(Array.flatMap(plans, (plan) => Array.fromIterable(plan.places)))
  const ways = new Map([
    ...Array.flatMap(plans, (plan) => Array.fromIterable(plan.ways)),
    ...Array.flatMap(across, (wire) => {
      const [from, to] = [at(rows, rowOf(wire.from)), at(rows, rowOf(wire.to))]
      return from === undefined || to === undefined
        ? []
        : [[wire.name, wayAcross(wire, { from, to, rows }, { columnOf, places })] as const]
    })
  ])
  return {
    width: largest(plans, 0, ({ width }) => width),
    height: largest(rows, 0, ({ bottom }) => bottom),
    places,
    ways
  }
}

/**
 * Lays parts out from left to right along their wires, in a shape: how high its
 * columns are, how many rows they are in, how many nodes are stacked, and which
 * parts are put a little elsewhere. With `labels` in place of links they are only in order, and close to each other.
 */
import { Array, Order } from "effect"
import { cards } from "./cards.ts"
import { columnsOf, withoutLoops } from "./columns.ts"
import type { Nudges, Part, Plan, Wire } from "./graph.ts"
import { canCut, placeRows } from "./rows.ts"
import { stacked } from "./stacks.ts"

export interface Shape {
  readonly height: number
  readonly pull: "Left" | "Right"
  readonly rows: number
  readonly stacks: number
  readonly labels: boolean
  readonly nudges: Nudges
}

/** A plan, and how many rows and stacked nodes it has, which can be fewer than its shape says. */
export interface Flow extends Plan {
  readonly rows: number
  readonly stacks: number
}

// The columns with some parts in another, but never where a wire would run back
// or beyond what is pinned to an end.
const nudged = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  nudges: Nudges
): ReadonlyArray<ReadonlyArray<Part>> => {
  const parts = Array.flatten(columns)
  const moving = Array.filter(parts, ({ id, pinned }) => pinned === "No" && (nudges.get(id)?.right ?? 0) !== 0)
  if (moving.length === 0) {
    return columns
  }
  const columnOf = new Map(
    Array.flatMap(columns, (column, index) => Array.map(column, (part) => [part, index] as const))
  )
  const indexOf = (part: Part): number => columnOf.get(part) ?? 0
  const isPast = (part: Part, to: number): boolean =>
    (part.pinned === "First" && to <= indexOf(part)) || (part.pinned === "Last" && to >= indexOf(part))
  for (const part of moving) {
    const to = indexOf(part) + (nudges.get(part.id)?.right ?? 0)
    const isBlocked =
      Array.some(parts, (each) => isPast(each, to)) ||
      Array.some(
        wires,
        (wire) => (wire.from === part && indexOf(wire.to) <= to) || (wire.to === part && indexOf(wire.from) >= to)
      )
    if (!isBlocked) {
      columnOf.set(part, to)
    }
  }
  const indices = Array.sort(Array.dedupe(Array.fromIterable(columnOf.values())), Order.Number)
  return Array.map(indices, (index) => Array.filter(parts, (part) => columnOf.get(part) === index))
}

/** The plan of parts in this shape. A wire that closes a loop is left to run straight back. */
export const flow = (
  parts: ReadonlyArray<Part>,
  wires: ReadonlyArray<Wire>,
  { height, labels, nudges, pull, rows, stacks }: Shape
): Flow => {
  const forward = withoutLoops(parts, wires)
  if (labels) {
    return { ...cards(parts, forward, height), rows: 1, stacks: 0 }
  }
  const turned = new Set(
    Array.map(
      Array.filter(forward, (wire) => wire.turned),
      ({ name }) => name
    )
  )
  const isJoined = Array.some(parts, ({ id }) => nudges.get(id)?.joins !== undefined)
  const stack = stacks > 0 || isJoined ? stacked(parts, forward, { height, nudges, times: stacks }) : undefined
  const [ownParts, ownWires] = stack === undefined ? [parts, forward] : [stack.parts, stack.wires]
  const columns = nudged(columnsOf(ownParts, ownWires, { height, pull }), ownWires, nudges)
  const plan = placeRows(columns, ownWires, { count: rows, nudges })
  const { ways, ...all } = stack === undefined ? plan : stack.spread(plan)
  return {
    ...all,
    ways: new Map(Array.filter(Array.fromIterable(ways), ([name]) => !turned.has(name))),
    rows: canCut(columns, rows) ? rows : 1,
    stacks: stack?.count ?? 0
  }
}

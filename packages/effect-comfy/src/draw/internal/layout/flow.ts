/**
 * Lays parts out from left to right along their wires, in a shape: how high its
 * columns are, how many rows they are in, how many nodes are stacked, and which
 * parts are put a little elsewhere. With `labels` in place of links they are only in order, and close to each other.
 */
import { Array, Option, Order } from "effect"
import { cards } from "./cards.ts"
import { columnsOf, withoutLoops } from "./columns.ts"
import { type Nudges, type Part, type Plan, shifted, spacing, type Wire, wiresAmong } from "./graph.ts"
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
  const stack = stacks > 0 ? stacked(parts, forward, { height, times: stacks }) : undefined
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

// The parts that wires join to each other, together.
const joined = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>): ReadonlyArray<ReadonlyArray<Part>> => {
  const beside = new Map(Array.map(parts, (part) => [part, Array.empty<Part>()] as const))
  for (const { from, to } of wires) {
    beside.get(from)?.push(to)
    beside.get(to)?.push(from)
  }
  const seen = new Set<Part>()
  return Array.flatMap(parts, (first) => {
    if (seen.has(first)) {
      return []
    }
    seen.add(first)
    const own = [first]
    for (const part of own) {
      for (const next of beside.get(part) ?? []) {
        if (!seen.has(next)) {
          seen.add(next)
          own.push(next)
        }
      }
    }
    return [own]
  })
}

const byArea = Order.flip(Order.mapInput(Order.Number, ({ height, width }: Plan) => height * width))

/**
 * The plan of parts that need not all be joined: each lot that is, on its own,
 * the largest first and the others below each other where there is room. Not when
 * a part has its place at one side of all the others.
 */
export const packed = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>, shape: Shape): Flow => {
  const lots = joined(parts, wires)
  if (shape.labels || lots.length < 2 || Array.some(parts, ({ pinned }) => pinned !== "No")) {
    return flow(parts, wires, shape)
  }
  // Only what most of the workflow is in is shaped.
  const plain = { ...shape, rows: 1, stacks: 0 }
  const plans = Array.sort(
    Array.map(lots, (lot) => flow(lot, wiresAmong(lot, wires), lot.length > parts.length / 2 ? shape : plain)),
    byArea
  )
  const height = Array.reduce(plans, shape.height, (most, plan) => Math.max(most, plan.height))
  const shelves: Array<{ readonly x: number; readonly width: number; y: number }> = []
  let width = 0
  const placed = Array.map(plans, (plan) => {
    let shelf = Option.getOrUndefined(
      Array.findFirst(shelves, (each) => each.y + plan.height <= height + 1 && plan.width <= each.width * 1.02)
    )
    if (shelf === undefined) {
      shelf = { x: width > 0 ? width + spacing.column : 0, width: plan.width, y: 0 }
      shelves.push(shelf)
      width = shelf.x + shelf.width
    }
    const at = { x: shelf.x, y: shelf.y }
    shelf.y += plan.height + spacing.part * 1.5
    return { ...shifted(plan, at), bottom: at.y + plan.height, rows: plan.rows, stacks: plan.stacks }
  })
  return {
    width,
    height: Array.reduce(placed, 0, (most, { bottom }) => Math.max(most, bottom)),
    places: new Map(Array.flatMap(placed, ({ places }) => Array.fromIterable(places))),
    ways: new Map(Array.flatMap(placed, ({ ways }) => Array.fromIterable(ways))),
    rows: Array.reduce(placed, 1, (most, { rows }) => Math.max(most, rows)),
    stacks: Array.reduce(placed, 0, (sum, { stacks }) => sum + stacks)
  }
}

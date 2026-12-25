/**
 * Lays parts out from left to right along their wires. It does so in a shape: how
 * high the columns are, how many rows they are in, and how many nodes are stacked.
 * Or it has an arrangement, which says what is in each column, and only needs to
 * place that.
 */
import { Array, Order } from "effect"
import { cards } from "./cards.ts"
import { columnsOf, turnedRound, withoutLoops } from "./columns.ts"
import { type Part, type Plan, placeOf, type Wire } from "./graph.ts"
import { type Columns, inRows, placeRows } from "./rows.ts"
import { stacked, type Stacked, stacksOf } from "./stacks.ts"

/** With `labels` in place of links, parts are only in order, and close to each other. */
export interface Shape {
  readonly height: number
  readonly pull: "Left" | "Right"
  readonly rows: number
  readonly stacks: number
  readonly labels: boolean
}

/**
 * The ids of parts by where these are: in rows from the top, columns from the
 * left and stacks from the top, which are most often of one. A part that is pinned
 * to an end is not in it.
 */
export type Arrangement = ReadonlyArray<ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>>>

/** A plan, and how many rows and stacked nodes it has, which can be fewer than its shape says. */
export interface Flow extends Plan {
  readonly rows: number
  readonly stacks: number
  readonly arrangement: Arrangement
}

// The parts in rows and stacks before they have a place, with no wire that runs back.
interface Arranged {
  readonly rows: ReadonlyArray<Columns>
  readonly stack: Stacked
  readonly wires: ReadonlyArray<Wire>
}

const inShape = (parts: ReadonlyArray<Part>, given: ReadonlyArray<Wire>, shape: Shape): Arranged => {
  const wires = withoutLoops(parts, given)
  const stack = stacked(stacksOf(parts, wires, { height: shape.height, times: shape.stacks }), wires)
  return { stack, wires, rows: inRows(columnsOf(stack.parts, stack.wires, shape), stack.wires, shape.rows) }
}

const inOrder = (parts: ReadonlyArray<Part>, given: ReadonlyArray<Wire>, arrangement: Arrangement): Arranged => {
  const known = new Map(Array.map(parts, (part) => [part.id, part] as const))
  const pinnedAt = (side: Part["pinned"]) => {
    const own = Array.filter(parts, ({ pinned }) => pinned === side)
    return own.length > 0 ? [Array.map(own, (part) => [part])] : []
  }
  const all = Array.map(arrangement, (row, index) => [
    ...(index === 0 ? pinnedAt("First") : []),
    ...Array.map(row, (column) =>
      Array.map(column, (ids) =>
        Array.flatMap(ids, (id) => {
          const part = known.get(id)
          return part === undefined ? [] : [part]
        })
      )
    ),
    ...(index === arrangement.length - 1 ? pinnedAt("Last") : [])
  ])
  const stacks = Array.flatten(Array.flatten(all))
  const order = new Map(Array.map(Array.flatten(stacks), (part, index) => [part, index] as const))
  const wires = Array.map(given, (wire) =>
    (order.get(wire.from) ?? 0) > (order.get(wire.to) ?? 0) ? turnedRound(wire) : wire
  )
  const stack = stacked(stacks, wires)
  return {
    stack,
    wires,
    rows: Array.map(all, (row) =>
      Array.map(row, (column) => Array.flatMap(column, ([top]) => (top === undefined ? [] : [stack.wholeOf(top)])))
    )
  }
}

// The ids of what is in these rows, now that it has places.
const arrangementOf = ({ rows, stack }: Arranged, plan: Plan): Arrangement => {
  const fromTop = Order.mapInput(Order.Number, (part: Part) => placeOf(plan, part).y)
  return Array.map(rows, (row) =>
    Array.filter(
      Array.map(row, (column) =>
        Array.map(
          Array.sort(
            Array.filter(column, ({ pinned }) => pinned === "No"),
            fromTop
          ),
          (whole) => Array.map(stack.within(whole), ({ id }) => id)
        )
      ),
      (column) => column.length > 0
    )
  )
}

/** The plan of parts in this shape or arrangement. A wire that closes a loop is left to run straight back. */
export const flow = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>, form: Shape | Arrangement): Flow => {
  const isShape = "height" in form
  if (isShape && form.labels) {
    return { ...cards(parts, withoutLoops(parts, wires), form.height), rows: 1, stacks: 0, arrangement: [] }
  }
  const arranged = isShape ? inShape(parts, wires, form) : inOrder(parts, wires, form)
  const { rows, stack } = arranged
  const plan = placeRows(rows, stack.wires, isShape ? "Any" : "Given")
  const { ways, ...all } = stack.spread(plan)
  const turned = new Set(
    Array.map(
      Array.filter(arranged.wires, (wire) => wire.turned),
      ({ name }) => name
    )
  )
  return {
    ...all,
    ways: turned.size === 0 ? ways : new Map(Array.filter(Array.fromIterable(ways), ([name]) => !turned.has(name))),
    rows: rows.length,
    stacks: parts.length - stack.parts.length,
    arrangement: isShape ? arrangementOf(arranged, plan) : form
  }
}

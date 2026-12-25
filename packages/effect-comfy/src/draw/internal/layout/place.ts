/**
 * Gives the parts of each column their order and their height, so that wires
 * run level and cross little, and a wire that passes a column a lane there
 * between its parts.
 */
import { Array, Order as Ordering } from "effect"
import type { Bend, Point } from "../../WorkflowView.ts"
import { at, largest } from "../lists.ts"
import { isClear, pathOf } from "./curves.ts"
import { lane, type Part, type Plan, right, spacing, widest, type Wire } from "./graph.ts"

// One end of a wire at a cell, how far below its top, and the cell it runs to.
interface Tie {
  readonly at: number
  readonly to: Cell
  readonly toAt: number
  readonly side: "Left" | "Right"
}

// What has a place in a column: a part, or a lane for the wires of one output.
interface Cell {
  readonly part: Part | undefined
  readonly height: number
  readonly ties: Array<Tie>
  y: number
  // Where its wires would have it, and how many of them there are.
  wanted: number
  weight: number
}

const cellFor = (part: Part | undefined): Cell => ({
  part,
  height: part?.height ?? lane.height,
  ties: [],
  y: 0,
  wanted: 0,
  weight: 0
})

const spaceBetween = (above: Cell, below: Cell): number =>
  above.part === undefined && below.part === undefined
    ? lane.between
    : above.part === undefined || below.part === undefined
      ? lane.beside
      : spacing.part

/** Whether the parts of a column stay in the order they are given in. */
export type Order = "Given" | "Any"

/** A plan that also has where its columns are and how wide. */
export interface Placed extends Plan {
  readonly columns: ReadonlyArray<{ readonly x: number; readonly width: number }>
}

// How far down each cell of a column is when they are as close as they can be,
// and how high the column is then.
interface Closest {
  readonly offsets: ReadonlyArray<number>
  readonly height: number
}

const closest = (column: ReadonlyArray<Cell>): Closest => {
  let y = 0
  const offsets = Array.map(column, (cell, index) => {
    const above = at(column, index - 1)
    y += above === undefined ? 0 : above.height + spaceBetween(above, cell)
    return y
  })
  return { offsets, height: y + (column.at(-1)?.height ?? 0) }
}

// Moves the cells of a column as near as can be to where each is wanted, in
// their order, apart, and within the height that the highest column needs. Those
// that push each other are a block, around the middle of what they want. This runs
// more often than all else, so it keeps the blocks as lists of numbers.
const settle = (column: ReadonlyArray<Cell>, { height, offsets }: Closest, most: number): void => {
  const starts: Array<number> = []
  const tops: Array<number> = []
  const weights: Array<number> = []
  for (let index = 0; index < column.length; index += 1) {
    const cell = at(column, index)
    let start = index
    let weight = cell?.weight ?? 0
    let top = (cell?.wanted ?? 0) - (at(offsets, index) ?? 0)
    for (let above = tops.at(-1); above !== undefined && above > top; above = tops.at(-1)) {
      const heavier = weights.pop() ?? 0
      top = (above * heavier + top * weight) / (heavier + weight)
      weight += heavier
      start = starts.pop() ?? start
      tops.pop()
    }
    starts.push(start)
    tops.push(top)
    weights.push(weight)
  }
  for (let block = 0; block < starts.length; block += 1) {
    const top = Math.max(0, Math.min(at(tops, block) ?? 0, most - height))
    for (let index = at(starts, block) ?? 0; index < (starts[block + 1] ?? column.length); index += 1) {
      const cell = at(column, index)
      if (cell !== undefined) {
        cell.y = top + (at(offsets, index) ?? 0)
      }
    }
  }
}

// A lane that goes on in the next column counts for more, to run straight.
const straight = 4

const aim = (cell: Cell, side: Tie["side"] | "Both"): void => {
  let sum = 0
  let weight = 0
  for (const tie of cell.ties) {
    if (side === "Both" || tie.side === side) {
      const pull = cell.part === undefined && tie.to.part === undefined ? straight : 1
      sum += pull * (tie.to.y + tie.toAt - tie.at)
      weight += pull
    }
  }
  cell.wanted = weight > 0 ? sum / weight : cell.y
  cell.weight = weight > 0 ? weight : 0.05
}

const byMiddle = Ordering.mapInput(Ordering.Number, ({ height, wanted }: Cell) => wanted + height / 2)

// How many wires of two cells cross when `a` is above `b`.
const crossings = (a: Cell, b: Cell): number => {
  let count = 0
  for (const one of a.ties) {
    for (const other of b.ties) {
      if (one.side === other.side && one.to.y + one.toAt > other.to.y + other.toAt) {
        count += 1
      }
    }
  }
  return count
}

// A part that has its order from what is given: a port at the edge of a group never has.
const isKept = ({ part }: Cell, order: Order): boolean =>
  order === "Given" && part !== undefined && part.pinned === "No"

// Sorts what is in a column by where it is wanted. Parts that keep their order
// have what does not between them.
const sort = (column: Array<Cell>, order: Order): void => {
  const kept = Array.filter(column, (cell) => isKept(cell, order))
  if (kept.length === 0) {
    column.sort(byMiddle)
    return
  }
  const others = Array.sort(
    Array.filter(column, (cell) => !isKept(cell, order)),
    byMiddle
  )
  let count = 0
  for (const [index, cell] of kept.entries()) {
    let other = at(others, count)
    while (other !== undefined && byMiddle(other, cell) < 0) {
      column[index + count] = other
      count += 1
      other = at(others, count)
    }
    column[index + count] = cell
  }
  for (const [index, other] of Array.drop(others, count).entries()) {
    column[kept.length + count + index] = other
  }
}

// Swaps neighbors where that leaves fewer crossings.
const uncross = (column: Array<Cell>, order: Order): boolean => {
  let isBetter = false
  for (let index = 1; index < column.length; index += 1) {
    const [above, below] = [at(column, index - 1), at(column, index)]
    if (
      above !== undefined &&
      below !== undefined &&
      !(isKept(above, order) && isKept(below, order)) &&
      crossings(below, above) < crossings(above, below)
    ) {
      column[index - 1] = below
      column[index] = above
      const y = Math.min(above.y, below.y)
      below.y = y
      above.y = y + below.height + spaceBetween(below, above)
      isBetter = true
    }
  }
  return isBetter
}

// Sorts each column by where its wires on one side go, and moves what is in it there.
const sortAll = (
  columns: ReadonlyArray<Array<Cell>>,
  side: Tie["side"],
  { most, order }: { readonly most: number; readonly order: Order }
): void => {
  for (const column of side === "Right" ? Array.reverse(columns) : columns) {
    for (const cell of column) {
      aim(cell, side)
    }
    sort(column, order)
    settle(column, closest(column), most)
  }
}

// Moves what is in each column to where its wires go, so many times over.
const settleAll = (columns: ReadonlyArray<ReadonlyArray<Cell>>, most: number, times: number): void => {
  const each = Array.map(columns, (column) => [column, closest(column)] as const)
  for (let round = 0; round < times; round += 1) {
    for (const [column, close] of each) {
      for (const cell of column) {
        aim(cell, "Both")
      }
      settle(column, close, most)
    }
  }
}

// Sorts each column by where its wires come from and go to, over and over, and
// then only moves what is in it.
const settleColumns = (columns: ReadonlyArray<Array<Cell>>, order: Order): void => {
  const heights = Array.map(columns, (column) => {
    const { height, offsets } = closest(column)
    for (const [cell, y] of Array.zip(column, offsets)) {
      cell.y = y
    }
    return height
  })
  const most = largest(heights, 0, (height) => height)
  for (const [column, height] of Array.zip(columns, heights)) {
    for (const cell of column) {
      cell.y += (most - height) / 2
    }
  }
  // Parts that are in order already find their heights sooner.
  const rounds = order === "Given" ? 2 : 4
  for (let round = 0; round < rounds; round += 1) {
    sortAll(columns, "Left", { most, order })
    sortAll(columns, "Right", { most, order })
  }
  for (let round = 0; round < rounds; round += 1) {
    const better = Array.map(columns, (column) => uncross(column, order))
    if (!Array.contains(better, true)) {
      break
    }
    settleAll(columns, most, 2)
  }
  settleAll(columns, most, 2 * rounds)
}

const tie = (a: readonly [cell: Cell, at: number], b: readonly [cell: Cell, at: number]): void => {
  a[0].ties.push({ at: a[1], to: b[0], toAt: b[1], side: "Right" })
  b[0].ties.push({ at: b[1], to: a[0], toAt: a[1], side: "Left" })
}

// Columns with a height for each part, which goes with any space between them. A
// wire that is in `direct` has no lane: it runs straight past the columns between.
const settled = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  direct: ReadonlySet<string>,
  order: Order
): ((beside: ReadonlyArray<number>) => Placed) => {
  const cells = new Map(Array.map(Array.flatten(columns), (part) => [part, cellFor(part)] as const))
  const cellOf = (part: Part): Cell => cells.get(part) ?? cellFor(part)
  const rows = Array.map(columns, (column): Array<Cell> => Array.map(column, (part) => cellOf(part)))
  const columnOf = new Map(
    Array.flatMap(columns, (column, index) => Array.map(column, (part) => [part, index] as const))
  )
  const lanes = new Map<string, Cell>()
  const passing = new Map<string, Array<readonly [column: number, cell: Cell]>>()
  // How many outputs have wires in the space after each column.
  const sources = Array.map(columns, () => new Set<string>())
  for (const wire of wires) {
    const [first, last] = [columnOf.get(wire.from) ?? 0, columnOf.get(wire.to) ?? 0]
    let from: readonly [Cell, number] = [cellOf(wire.from), wire.out]
    const isDirect = direct.has(wire.name)
    const passes: Array<readonly [number, Cell]> = []
    for (let index = first; index < last; index += 1) {
      at(sources, index)?.add(wire.source)
      if (index > first && !isDirect) {
        const key = `${index}/${wire.source}`
        const known = lanes.get(key)
        const cell = known ?? cellFor(undefined)
        if (known === undefined) {
          lanes.set(key, cell)
          at(rows, index)?.push(cell)
          tie(from, [cell, lane.height / 2])
        }
        passes.push([index, cell])
        from = [cell, lane.height / 2]
      }
    }
    if (last > first) {
      tie(from, [cellOf(wire.to), wire.into])
    }
    if (passes.length > 0) {
      passing.set(wire.name, passes)
    }
  }
  settleColumns(rows, order)
  const widths = Array.map(columns, (column) => widest(column))
  const all = Array.flatten(rows)
  const top = -largest(all, -Infinity, ({ y }) => -y)
  const height = largest(all, 0, (cell) => cell.y + cell.height - top)
  return (beside) => {
    const [end, spans] = Array.mapAccum(Array.zip(widths, sources), 0, (x, [width, { size }], index) => {
      const space =
        index === columns.length - 1
          ? 0
          : spacing.column + Math.min(spacing.mostWires, size) * spacing.wire + (at(beside, index) ?? 0)
      return [x + width + space, { x, width }] as const
    })
    const places = new Map<Part, Point>()
    for (const [column, { width, x }] of Array.zip(rows, spans)) {
      for (const { part, y } of column) {
        if (part !== undefined) {
          places.set(part, { x: x + (width - part.width) / 2, y: y - top })
        }
      }
    }
    const ways = new Map(
      Array.map(Array.fromIterable(passing), ([name, passes]) => {
        const bends = Array.flatMap(passes, ([index, cell]): ReadonlyArray<Bend> => {
          const { width, x } = at(spans, index) ?? { x: 0, width: 0 }
          const y = cell.y - top + lane.height / 2
          return [
            { x, y, angle: right },
            { x: x + width, y, angle: right }
          ]
        })
        return [name, bends] as const
      })
    )
    return { width: end, height, places, ways, columns: spans }
  }
}

// Those of these wires that run behind no part without a lane.
const clearIn = (plan: Placed, wires: ReadonlyArray<Wire>): ReadonlyArray<Wire> =>
  Array.filter(wires, (wire) => isClear(pathOf(plan, wire, []), plan.places, wire, []))

/**
 * Places the parts of these columns, in this order in each or in the one that
 * wires cross least in. Gives what does so with more space after some columns, for
 * what runs down there. A wire gets lanes only where a straight one would run
 * behind a part.
 */
export const place = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  order: Order
): ((beside: ReadonlyArray<number>) => Placed) => {
  const first = settled(columns, wires, new Set(), order)
  // By the names of the wires that have no lanes.
  const others = new Map<string, ReturnType<typeof settled>>()
  return (beside) => {
    const plan = first(beside)
    if (plan.ways.size === 0) {
      return plan
    }
    const long = Array.filter(wires, ({ name }) => plan.ways.has(name))
    const direct = clearIn(plan, long)
    if (direct.length === 0) {
      return plan
    }
    // Without their lanes all moves a little closer, which can put a part in the way.
    const names = Array.map(direct, ({ name }) => name)
    const key = Array.join(names, " ")
    const other = others.get(key) ?? settled(columns, wires, new Set(names), order)
    others.set(key, other)
    const closer = other(beside)
    return clearIn(closer, direct).length === direct.length ? closer : plan
  }
}

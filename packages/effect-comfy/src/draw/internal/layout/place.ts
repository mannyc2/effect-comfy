/**
 * Gives the parts of each column their order and their height, so that wires
 * run level and cross little, and a wire that passes a column a lane there
 * between its parts.
 */
import { Array, Order } from "effect"
import type { Bend, Point } from "../../WorkflowView.ts"
import { at, largest } from "../lists.ts"
import { isClear, pathOf } from "./curves.ts"
import { lane, type Nudges, type Part, type Plan, right, spacing, widest, type Wire } from "./graph.ts"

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
  // How far above where its wires would have it.
  readonly up: number
  readonly height: number
  readonly ties: Array<Tie>
  y: number
  // Where its wires would have it, and how many of them there are.
  wanted: number
  weight: number
}

const cellFor = (part: Part | undefined, up = 0): Cell => ({
  part,
  up,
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

/** A plan that also has where its columns are and how wide. */
export interface Columns extends Plan {
  readonly columns: ReadonlyArray<{ readonly x: number; readonly width: number }>
}

// How far down each cell of a column is when they are as close as they can be,
// and how high the column is then.
const closest = (column: ReadonlyArray<Cell>): { readonly offsets: ReadonlyArray<number>; readonly height: number } => {
  let y = 0
  const offsets = Array.map(column, (cell, index) => {
    const above = at(column, index - 1)
    y += above === undefined ? 0 : above.height + spaceBetween(above, cell)
    return y
  })
  return { offsets, height: y + (column.at(-1)?.height ?? 0) }
}

// Cells that touch and move as one, and how far down each is from the first of
// the column when all are close.
interface Block {
  readonly y: number
  readonly weight: number
  readonly cells: Array<readonly [cell: Cell, offset: number]>
}

// Moves the cells of a column as near as can be to where each is wanted, in
// their order, apart, and within the height that the highest column needs. Those
// that push each other end up around the middle of what they want.
const settle = (column: ReadonlyArray<Cell>, most: number): void => {
  const { height, offsets } = closest(column)
  const blocks: Array<Block> = []
  for (const [cell, offset] of Array.zip(column, offsets)) {
    let block: Block = { y: cell.wanted - offset, weight: cell.weight, cells: [[cell, offset]] }
    for (let above = blocks.at(-1); above !== undefined && above.y > block.y; above = blocks.at(-1)) {
      blocks.pop()
      const weight = above.weight + block.weight
      above.cells.push(...block.cells)
      block = { y: (above.y * above.weight + block.y * block.weight) / weight, weight, cells: above.cells }
    }
    blocks.push(block)
  }
  for (const { cells, y } of blocks) {
    for (const [cell, offset] of cells) {
      cell.y = Math.max(0, Math.min(y, most - height)) + offset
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
  cell.wanted = (weight > 0 ? sum / weight : cell.y) - cell.up
  cell.weight = weight > 0 ? weight : 0.05
}

const byMiddle = Order.mapInput(Order.Number, ({ height, wanted }: Cell) => wanted + height / 2)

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

// Swaps neighbors where that leaves fewer crossings.
const uncross = (column: Array<Cell>): boolean => {
  let isBetter = false
  for (let index = 1; index < column.length; index += 1) {
    const [above, below] = [at(column, index - 1), at(column, index)]
    if (above !== undefined && below !== undefined && crossings(below, above) < crossings(above, below)) {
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

const settleAll = (columns: ReadonlyArray<Array<Cell>>, side: Tie["side"] | "Both", most: number): void => {
  for (const column of side === "Right" ? Array.reverse(columns) : columns) {
    for (const cell of column) {
      aim(cell, side)
    }
    if (side !== "Both") {
      column.sort(byMiddle)
    }
    settle(column, most)
  }
}

// Sorts each column by where its wires come from and go to, over and over, and
// then only moves what is in it.
const settleColumns = (columns: ReadonlyArray<Array<Cell>>): void => {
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
  for (let round = 0; round < 4; round += 1) {
    settleAll(columns, "Left", most)
    settleAll(columns, "Right", most)
  }
  for (let round = 0; round < 4; round += 1) {
    const better = Array.map(columns, (column) => uncross(column))
    if (!Array.contains(better, true)) {
      break
    }
    settleAll(columns, "Both", most)
    settleAll(columns, "Both", most)
  }
  for (let round = 0; round < 8; round += 1) {
    settleAll(columns, "Both", most)
  }
}

const tie = (a: readonly [cell: Cell, at: number], b: readonly [cell: Cell, at: number]): void => {
  a[0].ties.push({ at: a[1], to: b[0], toAt: b[1], side: "Right" })
  b[0].ties.push({ at: b[1], to: a[0], toAt: a[1], side: "Left" })
}

/** What else there is: the parts to put elsewhere, and more space after each column for what runs down there. */
export interface Around {
  readonly nudges: Nudges
  readonly beside: ReadonlyArray<number>
}

// A wire that is in `direct` has no lane: it runs straight past the columns between.
const arrange = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  direct: ReadonlySet<string>,
  { beside, nudges }: Around
): Columns => {
  const cells = new Map(
    Array.map(Array.flatten(columns), (part) => [part, cellFor(part, nudges.get(part.id)?.up)] as const)
  )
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
  settleColumns(rows)
  const widths = Array.map(columns, (column) => widest(column))
  const [end, spans] = Array.mapAccum(Array.zip(widths, sources), 0, (x, [width, { size }], index) => {
    const space =
      index === columns.length - 1
        ? 0
        : spacing.column + Math.min(spacing.mostWires, size) * spacing.wire + (at(beside, index) ?? 0)
    return [x + width + space, { x, width }] as const
  })
  const all = Array.flatten(rows)
  const top = -largest(all, -Infinity, ({ y }) => -y)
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
  return { width: end, height: largest(all, 0, ({ height, y }) => y + height - top), places, ways, columns: spans }
}

/**
 * Places the parts of these columns. A wire gets lanes only where a straight one
 * would run behind a part.
 */
export const place = (
  columns: ReadonlyArray<ReadonlyArray<Part>>,
  wires: ReadonlyArray<Wire>,
  around: Around
): Columns => {
  const plan = arrange(columns, wires, new Set(), around)
  if (plan.ways.size === 0) {
    return plan
  }
  const long = Array.filter(wires, ({ name }) => plan.ways.has(name))
  const clear = (own: Columns, those: ReadonlyArray<Wire>) =>
    Array.filter(those, (wire) => isClear(pathOf(own, wire, []), own.places, wire, []))
  const direct = clear(plan, long)
  if (direct.length === 0) {
    return plan
  }
  // Without their lanes all moves a little closer, which can put a part in the way.
  const closer = arrange(columns, wires, new Set(Array.map(direct, ({ name }) => name)), around)
  return clear(closer, direct).length === direct.length ? closer : plan
}

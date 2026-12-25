/**
 * Lays out parts that wires do not all join, as when a file has two workflows
 * beside each other: each lot that they do join on its own, and then the lots so
 * that all of it is as large as it can be in the picture.
 */
import { Array, Option, Order } from "effect"
import type { Point } from "../../WorkflowView.ts"
import { at, largest } from "../lists.ts"
import { type Arrangement, flow, type Flow, type Shape } from "./flow.ts"
import { cornerOf, type Part, type Plan, shifted, spacing, type Wire, wiresAmong } from "./graph.ts"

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

type Size = Pick<Plan, "width" | "height">

// From the top left to the bottom right, as they are in the workflow.
const inOrder = Order.mapInput(Order.Number, (lot: ReadonlyArray<Part>) => {
  const { x, y } = cornerOf(lot)
  return x + y
})

// The space between lots, more than that between parts.
const between = { x: spacing.column, y: spacing.part * 1.5 }

const turnedSize = ({ height, width }: Size): Size => ({ width: height, height: width })

// Where these go when each is below another for as long as they are no higher
// than `most`, and then in the next column. A column is as wide as its widest.
const inColumns = (sizes: ReadonlyArray<Size>, most: number, apart: Point): ReadonlyArray<Point> => {
  const columns: Array<{ x: number; width: number; height: number }> = []
  const spots = Array.map(sizes, ({ height, width }) => {
    let column = Option.getOrUndefined(Array.findFirst(columns, (each) => each.height + apart.y + height <= most + 1))
    if (column === undefined) {
      column = { x: 0, width: 0, height: -apart.y }
      columns.push(column)
    }
    const y = column.height + apart.y
    column.width = Math.max(column.width, width)
    column.height = y + height
    return { column, y }
  })
  let x = 0
  for (const column of columns) {
    column.x = x
    x += column.width + apart.x
  }
  return Array.map(spots, ({ column, y }) => ({ x: column.x, y }))
}

const inRows = (sizes: ReadonlyArray<Size>, most: number): ReadonlyArray<Point> =>
  Array.map(
    inColumns(
      Array.map(sizes, (size) => turnedSize(size)),
      most,
      { x: between.y, y: between.x }
    ),
    ({ x, y }) => ({ x: y, y: x })
  )

// How many lots to try in one column or row at the most.
const mostLots = 8

// How long a column has to be for the longest one, the first two, the first three
// and so on.
const reaches = (lengths: ReadonlyArray<number>, apart: number): ReadonlyArray<number> => {
  const least = largest(lengths, 0, (length) => length)
  const [, sums] = Array.mapAccum(Array.take(lengths, mostLots), -apart, (sum, length) => {
    const next = sum + apart + length
    return [next, Math.max(least, next)]
  })
  return Array.dedupe(sums)
}

const sizeOf = (sizes: ReadonlyArray<Size>, places: ReadonlyArray<Point>): Size => {
  const all = Array.zip(sizes, places)
  return {
    width: largest(all, 0, ([{ width }, { x }]) => x + width),
    height: largest(all, 0, ([{ height }, { y }]) => y + height)
  }
}

/** The arrangement of each lot, from the first that the workflow has. */
export type Arrangements = ReadonlyArray<Arrangement>

/** A plan of all lots. */
export interface Lots extends Omit<Flow, "arrangement"> {
  readonly arrangements: Arrangements
}

/** The plan of a lot by its arrangement, and the parts that it is of. */
export type Known = WeakMap<Arrangement, { readonly lot: ReadonlyArray<Part>; readonly plan: Flow }>

// The plan of a lot, which is known when it has the same parts in the same arrangement again.
const lotIn = (lot: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>, form: Shape | Arrangement, known: Known): Flow => {
  const before = "height" in form ? undefined : known.get(form)
  if (before !== undefined && Array.every(lot, (part, index) => part === before.lot[index])) {
    return before.plan
  }
  const plan = flow(lot, wiresAmong(lot, wires), form)
  known.set(plan.arrangement, { lot, plan })
  return plan
}

/**
 * The plan of parts that need not all be joined, each lot in this shape or in an
 * arrangement of its own, and all of them in the order that the workflow has them.
 * When a part has its place at one side of all the others, they are one lot.
 * `picture` is how many times as high as wide the room for the plan is.
 */
export const inLots = (
  parts: ReadonlyArray<Part>,
  wires: ReadonlyArray<Wire>,
  form: Shape | Arrangements,
  { known, picture }: { readonly known: Known; readonly picture: number }
): Lots => {
  const isWhole = ("labels" in form && form.labels) || Array.some(parts, ({ pinned }) => pinned !== "No")
  const lots = isWhole ? [parts] : Array.sort(joined(parts, wires), inOrder)
  const formOf = (index: number): Shape | Arrangement => ("height" in form ? form : (at(form, index) ?? []))
  if (lots.length < 2) {
    const plan = flow(parts, wires, formOf(0))
    return { ...plan, arrangements: [plan.arrangement] }
  }
  const plans = Array.map(lots, (lot, index) => lotIn(lot, wires, formOf(index), known))
  const all = [
    ...Array.map(
      reaches(
        Array.map(plans, ({ height }) => height),
        between.y
      ),
      (most) => inColumns(plans, most, between)
    ),
    ...Array.map(
      reaches(
        Array.map(plans, ({ width }) => width),
        between.x
      ),
      (most) => inRows(plans, most)
    )
  ]
  // How high the picture is, in units of the drawing.
  const extent = (places: ReadonlyArray<Point>): number => {
    const { height, width } = sizeOf(plans, places)
    return Math.max(width * picture, height)
  }
  const [first = [], ...others] = all
  const best = Array.reduce(others, first, (least, each) => (extent(each) < extent(least) - 1 ? each : least))
  const placed = Array.zipWith(plans, best, (plan, corner) => shifted(plan, corner))
  return {
    ...sizeOf(plans, best),
    places: new Map(Array.flatMap(placed, ({ places }) => Array.fromIterable(places))),
    ways: new Map(Array.flatMap(placed, (plan) => Array.fromIterable(plan.ways))),
    rows: Array.reduce(plans, 1, (most, { rows }) => Math.max(most, rows)),
    stacks: Array.reduce(plans, 0, (sum, { stacks }) => sum + stacks),
    arrangements: Array.map(plans, ({ arrangement }) => arrangement)
  }
}

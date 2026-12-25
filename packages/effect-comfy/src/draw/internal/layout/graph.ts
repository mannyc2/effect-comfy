/**
 * What a layout works on: parts with a size, and the wires between them. A part
 * is a node, a group with all that is in it, or nodes stacked on each other, so
 * that each step of a layout can take what the one before it made for a node.
 */
import { Array, Number } from "effect"
import type { Bend, Point } from "../../WorkflowView.ts"
import { largest } from "../lists.ts"

/**
 * A thing to place. Only a `Node` is stacked. A `Port` is where wires cross the
 * edge of a group. One that is `pinned` is alone at that end of the drawing.
 * Parts with the same `like` are of one class. `was` is
 * where the workflow has it.
 */
export interface Part {
  readonly id: string
  readonly kind: "Node" | "Whole" | "Port"
  readonly width: number
  readonly height: number
  readonly pinned: "First" | "Last" | "No"
  readonly like?: string | undefined
  readonly was: Point
}

/** The top left corner of where the workflow has these. */
export const cornerOf = (parts: ReadonlyArray<Pick<Part, "was">>): Point => ({
  x: Array.reduce(parts, Infinity, (least, { was }) => Math.min(least, was.x)),
  y: Array.reduce(parts, Infinity, (least, { was }) => Math.min(least, was.y))
})

/**
 * A link between two parts: how far below the top of each it ends, the output
 * it comes from, which wires that share one have in common, and a name of its
 * own. One that is `turned` closes a loop, and is laid out the other way round.
 */
export interface Wire {
  readonly from: Part
  readonly out: number
  readonly to: Part
  readonly into: number
  readonly source: string
  readonly name: string
  readonly turned: boolean
}

/** Where the parts are, with their top left corner from that of the whole, and the ways of the wires that bend. */
export interface Plan {
  readonly width: number
  readonly height: number
  readonly places: ReadonlyMap<Part, Point>
  readonly ways: ReadonlyMap<string, ReadonlyArray<Bend>>
}

/**
 * How many columns to the right, and how far above where its wires run level, a
 * part is put, or that it is in one column with a part it has a wire to: below
 * one that feeds it, or above one that it feeds.
 */
export interface Nudge {
  readonly right: number
  readonly up: number
  readonly joins?: "Above" | "Below" | undefined
}

/** The parts to put elsewhere than a layout has them, by id. */
export type Nudges = ReadonlyMap<string, Nudge>

/** The ways a link can run where it bends. */
export const right = 0
export const down = Math.PI / 2
export const left = Math.PI

/** The space between columns, more for each output whose wires run there, and between parts above each other. */
export const spacing = { column: 38, wire: 2, mostWires: 16, part: 20, row: 34, stack: 26 }

/** The height a wire takes in a column that it passes, and the space above and below it. */
export const lane = { height: 9, between: 4, beside: 12 }

/** Where a part is. */
export const placeOf = ({ places }: Pick<Plan, "places">, part: Part): Point => places.get(part) ?? { x: 0, y: 0 }

export const movedBy = <A extends Point>(at: A, { x, y }: Point): A => ({ ...at, x: at.x + x, y: at.y + y })

/** The plan with everything in it moved. */
export const shifted = (plan: Plan, by: Point): Plan => ({
  ...plan,
  places: new Map(Array.map(Array.fromIterable(plan.places), ([part, at]) => [part, movedBy(at, by)] as const)),
  ways: new Map(
    Array.map(
      Array.fromIterable(plan.ways),
      ([name, way]) => [name, Array.map(way, (bend) => movedBy(bend, by))] as const
    )
  )
})

/** How high parts are above each other. */
export const stackedHeight = (parts: ReadonlyArray<Part>): number =>
  Number.sumAll(Array.map(parts, ({ height }) => height)) + Math.max(0, parts.length - 1) * spacing.part

export const widest = (parts: ReadonlyArray<Part>): number => largest(parts, 0, ({ width }) => width)

/** The wires that both start and end among these parts. */
export const wiresAmong = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>): ReadonlyArray<Wire> => {
  const own = new Set(parts)
  return Array.filter(wires, ({ from, to }) => own.has(from) && own.has(to))
}

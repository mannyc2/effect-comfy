/**
 * How high the rows of a node are, in both looks, and how they share the height
 * it has: LiteGraph's numbers (ComfyUI_frontend 1.61.13, MIT, Copyright 2013
 * Javi Agenjo).
 */
import { Array, Predicate } from "effect"

/** How far the top of a node's body, which is where a file has it, is below its title bar. */
export const titleHeight = 30
export const rowHeight = 20
export const widgetHeight = 20
export const gap = 4

/** How much of a node's height a row takes: just so much, or that and a share of what is left. */
export type Height = number | { readonly least: number }

/** The least that rows take together. */
export const least = (heights: ReadonlyArray<Height>): number =>
  Array.reduce(heights, 0, (sum, each) => sum + (Predicate.isNumber(each) ? each : each.least))

/** The height of each row when they have `room` together. Those that can grow share what is left, equally. */
export const divided = (heights: ReadonlyArray<Height>, room: number): ReadonlyArray<number> => {
  const growing = Array.filter(heights, (each) => !Predicate.isNumber(each)).length
  const share = growing === 0 ? 0 : Math.max(0, room - least(heights)) / growing
  return Array.map(heights, (each) => (Predicate.isNumber(each) ? each : each.least + share))
}

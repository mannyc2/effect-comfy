/**
 * Sockets that take more than one type, which both looks draw as slices.
 */
import { Array, String } from "effect"
import type { Point } from "../WorkflowView.ts"
import type { Pen } from "./pen.ts"

/** The types a socket takes that the editor shows: the first three of `IMAGE,MASK`. */
export const typesOf = (type: string): ReadonlyArray<string> => Array.take(String.split(type, ","), 3)

/**
 * A disc cut into a slice of each color, or a ring when `inner` is more than
 * nothing. They run clockwise from the left, with dark lines between.
 */
export const drawSlices = (
  pen: Pen,
  at: Point,
  colors: ReadonlyArray<string>,
  { divider, inner, outer }: { readonly inner: number; readonly outer: number; readonly divider: number }
): void => {
  const turn = (2 * Math.PI) / colors.length
  const angle = (index: number) => index * turn - Math.PI
  for (const [index, color] of colors.entries()) {
    pen.arc(at, (inner + outer) / 2, angle(index), angle(index + 1), { stroke: color, strokeWidth: outer - inner })
  }
  for (const index of colors.keys()) {
    const [x, y] = [Math.cos(angle(index)), Math.sin(angle(index))]
    pen.line(
      [
        { x: at.x + x * inner, y: at.y + y * inner },
        { x: at.x + x * outer, y: at.y + y * outer }
      ],
      { stroke: "#000000", strokeWidth: divider }
    )
  }
}

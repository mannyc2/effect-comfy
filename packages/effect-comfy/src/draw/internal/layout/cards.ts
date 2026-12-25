/**
 * Puts parts below each other in columns like those of a newspaper: in the order
 * the workflow runs, as close as they can be. It leaves no way for links, which
 * labels at their ends show instead.
 */
import { Array } from "effect"
import { columnsOf } from "./columns.ts"
import { type Part, type Plan, spacing, widest, type Wire } from "./graph.ts"

const between = 20

/** The plan of parts in columns no higher than `height`, but for one part that is so alone. */
export const cards = (parts: ReadonlyArray<Part>, wires: ReadonlyArray<Wire>, height: number): Plan => {
  const inOrder = Array.flatten(columnsOf(parts, wires, { height: Infinity, pull: "Right" }))
  const columns: Array<Array<Part>> = []
  let bottom = Infinity
  for (const part of inOrder) {
    const last = columns.at(-1)
    if (last === undefined || bottom + spacing.part + part.height > height) {
      columns.push([part])
      bottom = part.height
    } else {
      last.push(part)
      bottom += spacing.part + part.height
    }
  }
  const [end, placed] = Array.mapAccum(columns, 0, (x, column) => {
    const width = widest(column)
    const [y, places] = Array.mapAccum(column, 0, (top, part) => [
      top + part.height + spacing.part,
      [part, { x: x + (width - part.width) / 2, y: top }] as const
    ])
    return [x + width + between, { places, height: y - spacing.part }]
  })
  return {
    width: Math.max(0, end - between),
    height: Array.reduce(placed, 0, (most, column) => Math.max(most, column.height)),
    places: new Map(Array.flatMap(placed, ({ places }) => places)),
    ways: new Map()
  }
}

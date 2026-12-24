/**
 * Tries a workflow in many shapes and keeps the one that is easiest to read in
 * the picture it is for.
 */
import { Array } from "effect"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { largest } from "../lists.ts"
import { costOf, leastCost, type Placement, straightened, type Weights } from "./cost.ts"
import { boundsOf } from "./curves.ts"
import { type Part, stackedHeight, type Wire } from "./graph.ts"
import { type Drawing, drawnWith, type Scope } from "./groups.ts"

/** The shapes that a layout can choose from, and what it goes by. */
export interface Style {
  /** How many rows it can be in. */
  readonly rows: ReadonlyArray<number>
  /** How many nodes can be stacked, in the workflow and in each group. */
  readonly stacks: ReadonlyArray<number>
  readonly inner: ReadonlyArray<number>
  /** How many heights of a column to try, or none for one column to each step. */
  readonly heights: number
  /** Whether labels at their ends show the links, and nothing between. */
  readonly labels: boolean
  readonly weights: Weights
}

/** A workflow in parts: its nodes in their groups, its links, and how wide the title of each group is. */
export interface Workflow {
  readonly scope: Scope
  readonly links: ReadonlyArray<Wire>
  readonly titles: ReadonlyMap<number, number>
}

export interface Found {
  readonly places: ReadonlyMap<Part, Point>
  readonly boxes: Drawing["boxes"]
  readonly ways: ReadonlyMap<string, ReadonlyArray<Bend>>
}

const nodesOf = ({ groups, nodes }: Scope): ReadonlyArray<Part> => [
  ...nodes,
  ...Array.flatMap(groups, (group) => nodesOf(group))
]

// The heights to try, evenly from that of the highest part to that of all below
// each other, on a scale where each is as many times the one before.
const heightsOf = (parts: ReadonlyArray<Part>, count: number): ReadonlyArray<number> => {
  const least = largest(parts, 1, ({ height }) => height)
  const most = Math.max(least, stackedHeight(parts))
  return count === 0
    ? [Infinity]
    : Array.dedupe(
        Array.makeBy(count, (index) => Math.round(least * (most / least) ** (index / Math.max(1, count - 1))))
      )
}

// Past this many nodes and links there are fewer shapes to try, so that a
// workflow of any size is drawn in a few seconds.
const plenty = 400

/** The best of the shapes that a style has. `scaleFor` says how large a drawing with these bounds is in its picture. */
export const search = (
  { links, scope, titles }: Workflow,
  { heights, inner, labels, rows, stacks, weights }: Style,
  scaleFor: (bounds: Box) => number
): Found | undefined => {
  const nodes = nodesOf(scope)
  const isLarge = nodes.length + links.length > plenty
  // About as high as the whole is when its nodes fill half of a picture of this shape.
  const shape =
    scaleFor({ x: 0, y: 0, width: 1, height: 100_000 }) / scaleFor({ x: 0, y: 0, width: 100_000, height: 1 })
  const area = Array.reduce(nodes, 0, (sum, { height, width }) => sum + (width + 60) * (height + 40))
  const innerHeight = Math.sqrt(area * shape) * 0.8
  let [best, least]: [Found | undefined, number] = [undefined, Infinity]
  const shown = labels ? [] : links
  const consider = (drawing: Drawing): void => {
    const boxes = Array.map(drawing.boxes, ({ box }) => box)
    const parts = Array.fromIterable(drawing.places)
    if (best !== undefined && leastCost(boundsOf(parts, [], boxes), scaleFor) >= least) {
      return
    }
    const placement: Placement = {
      places: drawing.places,
      ways: labels ? new Map() : drawing.ways,
      boxes,
      titles: Array.map(drawing.boxes, ({ box, index }) => ({
        x: box.x + 6,
        y: box.y + 3,
        width: Math.min(box.width, titles.get(index) ?? 0) + 6,
        height: 24
      }))
    }
    const all = placement.ways.size > 0 ? [straightened(placement, shown), placement] : [placement]
    for (const { places, ways } of all) {
      const cost = costOf({ ...placement, ways }, shown, { most: least, scaleFor, weights })
      if (best === undefined || cost < least) {
        best = { places, boxes: drawing.boxes, ways }
        least = cost
      }
    }
  }
  const within = scope.groups.length > 0 ? inner : [0]
  for (const innerStacks of isLarge ? Array.take(within, 1) : within) {
    const draw = drawnWith(scope, links, {
      height: heights === 0 ? Infinity : innerHeight,
      pull: "Right",
      rows: 1,
      stacks: innerStacks,
      labels
    })
    for (const pull of ["Right", "Left"] as const) {
      for (const height of heightsOf(nodes, isLarge ? Math.min(heights, 3) : heights)) {
        for (const count of rows) {
          for (const times of count === 1 && !isLarge ? stacks : Array.take(stacks, 1)) {
            const drawing = draw({ height, pull, rows: count, stacks: times, labels })
            // It has been tried without, unless there is nothing else.
            if (best !== undefined && (drawing.stacks < times || drawing.rows < count)) {
              break
            }
            consider(drawing)
          }
        }
      }
    }
  }
  return best
}

/**
 * The wires of a plan as they are drawn, as points close enough together to tell
 * what they run over.
 */
import { Array } from "effect"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { curveThrough } from "../wires.ts"
import { type Part, type Plan, placeOf, type Wire } from "./graph.ts"

/** A stretch of a path: some points on it, each with the next, and the box around them. */
interface Stretch {
  readonly points: ReadonlyArray<Point>
  readonly box: Box
}

/** The points along a curve, in stretches, and the box around all of it. */
export interface Path {
  readonly stretches: ReadonlyArray<Stretch>
  readonly box: Box
}

const around = (points: ReadonlyArray<Point>): Box => {
  let [x, y, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const at of points) {
    x = Math.min(x, at.x)
    y = Math.min(y, at.y)
    right = Math.max(right, at.x)
    bottom = Math.max(bottom, at.y)
  }
  return { x, y, width: right - x, height: bottom - y }
}

const aroundBoxes = (boxes: ReadonlyArray<Box>): Box => {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const { height, width, x, y } of boxes) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + width)
    bottom = Math.max(bottom, y + height)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export const touches = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

export const shrunk = ({ height, width, x, y }: Box, by: number): Box => ({
  x: x + by,
  y: y + by,
  width: width - 2 * by,
  height: height - 2 * by
})

// How many points there are on each piece of a curve, one that bends having more pieces.
const [few, many] = [6, 14]

/** The path of a link between two sockets by way of some bends. */
export const pathBetween = (from: Point, to: Point, bends: ReadonlyArray<Bend>): Path => {
  const flat = curveThrough(from, to, bends)
  const count = bends.length > 0 ? few : many
  const stretches: Array<Stretch> = []
  for (let start = 0; start + 7 < flat.length; start += 6) {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = flat.slice(start, start + 8)
    let points: Array<Point> = [{ x: x0, y: y0 }]
    for (let step = 1; step <= count; step += 1) {
      const t = step / count
      const s = 1 - t
      const [a, b, c, d] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t]
      const at = { x: a * x0 + b * x1 + c * x2 + d * x3, y: a * y0 + b * y1 + c * y2 + d * y3 }
      points.push(at)
      if (step % few === 0 || step === count) {
        stretches.push({ points, box: around(points) })
        points = [at]
      }
    }
  }
  return { stretches, box: aroundBoxes(Array.map(stretches, ({ box }) => box)) }
}

/** The path of a wire of a plan by way of some bends. */
export const pathOf = (plan: Pick<Plan, "places">, { from, into, out, to }: Wire, bends: ReadonlyArray<Bend>): Path => {
  const [start, end] = [placeOf(plan, from), placeOf(plan, to)]
  return pathBetween({ x: start.x + from.width, y: start.y + out }, { x: end.x, y: end.y + into }, bends)
}

// Whether some of the line from one point to another is in a box: what is left of
// it once it is cut to the box, side by side.
const isWithin = (from: Point, to: Point, { height, width, x, y }: Box): boolean => {
  let [start, end] = [0, 1]
  for (const [at, by, low, high] of [
    [from.x, to.x - from.x, x, x + width],
    [from.y, to.y - from.y, y, y + height]
  ] as const) {
    if (by === 0) {
      if (at <= low || at >= high) {
        return false
      }
    } else {
      const [one, other] = [(low - at) / by, (high - at) / by]
      start = Math.max(start, Math.min(one, other))
      end = Math.min(end, Math.max(one, other))
    }
  }
  return start < end
}

// Whether some of the line through these points is in a box.
const isThrough = (points: ReadonlyArray<Point>, box: Box): boolean => {
  let from: Point | undefined
  for (const to of points) {
    if (from !== undefined && isWithin(from, to, box)) {
      return true
    }
    from = to
  }
  return false
}

/** Whether a path goes through a box. */
export const runsOver = ({ box, stretches }: Path, over: Box): boolean =>
  touches(box, over) &&
  Array.some(stretches, (stretch) => touches(stretch.box, over) && isThrough(stretch.points, over))

/** How far a link can be over the edge of the node it ends at, and has to be from any other. */
const own = 14
const apart = -4

/** Whether nothing is in the way of a wire: no part of the plan, and none of these boxes. */
export const isClear = (
  path: Path,
  places: Plan["places"],
  { from, to }: Pick<Wire, "from" | "to">,
  boxes: ReadonlyArray<Box>
): boolean => {
  for (const [part, { x, y }] of places) {
    if (
      part.kind !== "Port" &&
      runsOver(
        path,
        shrunk({ x, y, width: part.width, height: part.height }, part === from || part === to ? own : apart)
      )
    ) {
      return false
    }
  }
  return !Array.some(boxes, (box) => runsOver(path, box))
}

const turn = (a: Point, b: Point, c: Point): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)

const cut = (a: Point, b: Point, c: Point, d: Point): boolean =>
  turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0

// Whether two lines through these points cut each other. Every pair of links is
// tried in every drawing, so this makes no lists.
const areCutting = (some: ReadonlyArray<Point>, others: ReadonlyArray<Point>): boolean => {
  let p: Point | undefined
  for (const q of some) {
    if (p !== undefined) {
      let r: Point | undefined
      for (const s of others) {
        if (r !== undefined && cut(p, q, r, s)) {
          return true
        }
        r = s
      }
    }
    p = q
  }
  return false
}

/** Whether two paths cross. */
export const areCrossing = (one: Path, other: Path): boolean => {
  if (!touches(one.box, other.box)) {
    return false
  }
  for (const a of one.stretches) {
    for (const b of other.stretches) {
      if (touches(a.box, b.box) && areCutting(a.points, b.points)) {
        return true
      }
    }
  }
  return false
}

/** The box around parts in their places, the paths of wires, and other boxes. */
export const boundsOf = (
  parts: ReadonlyArray<readonly [part: Part, at: Point]>,
  paths: ReadonlyArray<Path>,
  boxes: ReadonlyArray<Box>
): Box =>
  aroundBoxes([
    ...Array.map(parts, ([{ height, width }, { x, y }]) => ({ x, y, width, height })),
    ...Array.map(paths, ({ box }) => box),
    ...boxes
  ])

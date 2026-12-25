/**
 * How hard a drawing is to read, as one number to choose between layouts by.
 *
 * The weights are a judgement. They were set on some 860 workflows of ComfyUI's
 * gallery and of custom nodes, and held up on 560 others (docs/drawing.md).
 */
import { Array, Order } from "effect"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { areCrossing, boundsOf, isClear, type Path, pathOf, runsOver, shrunk, touches } from "./curves.ts"
import { type Part, placeOf, type Wire } from "./graph.ts"

/** What each fault of a drawing counts for, against labels of half the size, which count for 1. */
export interface Weights {
  /** A link that runs behind a node or over a group's title, of all links. */
  readonly behind: number
  /** Links that cross, to each link. */
  readonly crossing: number
  /** A link that runs back to the left, of all links. */
  readonly back: number
  /** A link as long as the drawing, of all links. */
  readonly length: number
  /** A link that does not run level from its start to its end, of all links. */
  readonly slant: number
  /** Twins that are not in line, to each link. */
  readonly twins: number
}

/** A workflow with everything in its place. `titles` are where groups have theirs. */
export interface Placement {
  readonly places: ReadonlyMap<Part, Point>
  readonly paths: ReadonlyArray<LinkPath>
  readonly boxes: ReadonlyArray<Box>
  readonly titles: ReadonlyArray<Box>
}

/** A link and the way it runs, which has no bends where it is straight. */
export interface LinkPath {
  readonly link: Wire
  readonly way: ReadonlyArray<Bend>
  readonly path: Path
}

// The size of labels that is easy to read, in pixels of the picture. Larger ones
// are better still, but less and less.
const readable = 9
const large = 0.6

const sizeCost = (label: number): number => {
  const larger = Math.log2(Math.max(label, 0.5) / readable)
  return larger > large ? -large / 2 - (larger - large) / 5 : larger > 0 ? -larger / 2 : -larger
}

// The size of a node's labels in canvas units.
const labelSize = 12

/** How large a workflow is drawn, at the least, for its labels to be easy to read. */
export const readableScale = readable / labelSize

// How much of a turn back a link is that runs to a node just below.
const justBelow = 0.35

// How much higher one end of a link is than the other for it to count as not level at all.
const slanted = 40

/** Two nodes of one class that feed the same node, as the prompts of a sampler do, or that the same node feeds. */
export type Twins = readonly [one: Part, other: Part]

// Whether they are straight above each other, or side by side.
const areInLine = (places: Placement["places"], [one, other]: Twins): boolean => {
  const [a, b] = [placeOf({ places }, one), placeOf({ places }, other)]
  return Math.abs(a.x + one.width / 2 - b.x - other.width / 2) < 1 || Math.abs(a.y - b.y) < 1
}

const fromLeft = Order.mapInput(Order.Number, ({ path }: LinkPath) => path.box.x)

// More crossings than this to a link are all the same.
const mostCrossings = 3

/** What a drawing is judged by. `scaleFor` says how large one with these bounds is in its picture. */
export interface Measures {
  readonly scaleFor: (bounds: Box) => number
  readonly twins: ReadonlyArray<Twins>
  readonly weights: Weights
}

/**
 * What a drawing costs for its size and for where its parts are, whatever ways its
 * links take. They can only make it cost more.
 */
export const costOfPlaces = (
  places: Placement["places"],
  links: ReadonlyArray<Wire>,
  bounds: Box,
  { scaleFor, twins, weights }: Measures
): number => {
  let [back, length, slant] = [0, 0, 0]
  for (const { from, into, out, to } of links) {
    const [start, end] = [placeOf({ places }, from), placeOf({ places }, to)]
    const [x, y] = [end.x - start.x - from.width, end.y + into - start.y - out]
    length += Math.hypot(x, y)
    slant += x < 8 ? 1 : Math.min(1, Math.abs(y) / slanted)
    if (x < 8) {
      const below = end.y - start.y - from.height
      back += below >= 0 && below < 70 && Math.abs(end.x - start.x) < 60 ? justBelow : 1
    }
  }
  const across = Math.max(1, Math.hypot(bounds.width, bounds.height))
  const apart = Array.filter(twins, (each) => !areInLine(places, each)).length
  return (
    sizeCost(labelSize * scaleFor(bounds)) +
    (weights.back * back + (weights.length * length) / across + weights.slant * slant + weights.twins * apart) /
      Math.max(1, links.length)
  )
}

/** What a placement costs, or `Infinity` once that is sure to be `most` or more. */
export const costOf = (
  { boxes, paths, places, titles }: Placement,
  links: ReadonlyArray<Wire>,
  measures: Measures,
  most: number
): number => {
  const { weights } = measures
  const parts = Array.fromIterable(places)
  const bounds = boundsOf(
    parts,
    Array.map(paths, ({ path }) => path),
    boxes
  )
  const count = Math.max(1, paths.length)
  const cost = costOfPlaces(places, links, bounds, measures)
  if (cost >= most) {
    return Infinity
  }
  let behind = 0
  for (const { link, path } of paths) {
    for (const [part, { x, y }] of parts) {
      const box = { x, y, width: part.width, height: part.height }
      if (touches(path.box, box) && runsOver(path, shrunk(box, part === link.from || part === link.to ? 14 : 5))) {
        behind += 1
      }
    }
    behind += Array.filter(titles, (title) => runsOver(path, title)).length / 2
  }
  const withBehind = cost + (weights.behind * behind) / count
  // As many crossings as it can have and still cost less.
  const allowed = ((most - withBehind) / weights.crossing) * count
  let crossings = 0
  // From the left, so that only those that start before one ends can cross it.
  const inOrder = Array.sort(paths, fromLeft)
  for (const [index, a] of inOrder.entries()) {
    const end = a.path.box.x + a.path.box.width
    for (let next = index + 1; next < inOrder.length; next += 1) {
      const b = inOrder[next]
      if (b === undefined || b.path.box.x >= end) {
        break
      }
      if (a.link.source !== b.link.source && areCrossing(a.path, b.path)) {
        crossings += 1
      }
    }
    if (Math.min(crossings, mostCrossings * count) >= allowed) {
      return Infinity
    }
  }
  return withBehind + weights.crossing * Math.min(mostCrossings, crossings / count)
}

/** The placement with every link straight that can be with nothing in its way, or none when that changes nothing. */
export const straightened = (placement: Placement): Placement | undefined => {
  const { places, titles } = placement
  let isSame = true
  const paths = Array.map(placement.paths, (each): LinkPath => {
    const { link, way } = each
    const [start, end] = [placeOf(placement, link.from), placeOf(placement, link.to)]
    if (way.length === 0 || end.x <= start.x + link.from.width + 20) {
      return each
    }
    const path = pathOf(placement, link, [])
    if (!isClear(path, places, link, titles)) {
      return each
    }
    isSame = false
    return { link, way: [], path }
  })
  return isSame ? undefined : { ...placement, paths }
}

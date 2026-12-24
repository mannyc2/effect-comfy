/**
 * How hard a drawing is to read, as one number to choose between layouts by.
 *
 * The weights are a judgement. They were set on some 860 workflows of ComfyUI's
 * gallery and of custom nodes, and held up on 560 others (docs/drawing.md).
 */
import { Array } from "effect"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { areCrossing, boundsOf, isClear, pathOf, runsOver, shrunk, touches } from "./curves.ts"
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
  /** Twins that are not in line, to each link. */
  readonly twins: number
}

/** A workflow with everything in its place. `titles` are where groups have theirs. */
export interface Placement {
  readonly places: ReadonlyMap<Part, Point>
  readonly ways: ReadonlyMap<string, ReadonlyArray<Bend>>
  readonly boxes: ReadonlyArray<Box>
  readonly titles: ReadonlyArray<Box>
}

// The size of labels that is easy to read, in pixels of the picture. Larger ones
// are better still, up to a point.
const readable = 9

const sizeCost = (label: number): number => {
  const larger = Math.log2(Math.max(label, 0.5) / readable)
  return larger > 0 ? -Math.min(larger, 0.6) / 2 : -larger
}

// The size of a node's labels in canvas units.
const labelSize = 12

/** How large a workflow is drawn, at the least, for its labels to be easy to read. */
export const readableScale = readable / labelSize

/** The least that a drawing so large costs, whatever is in it. */
export const leastCost = (bounds: Box, scaleFor: (bounds: Box) => number): number =>
  sizeCost(labelSize * scaleFor(bounds))

// How much of a turn back a link is that runs to a node just below.
const justBelow = 0.35

/** Two nodes of one class that feed the same node, as the two prompts of a sampler do. */
export type Twins = readonly [one: Part, other: Part]

// Whether they are straight above each other, or side by side.
const areInLine = (places: Placement["places"], [one, other]: Twins): boolean => {
  const [a, b] = [placeOf({ places }, one), placeOf({ places }, other)]
  return Math.abs(a.x + one.width / 2 - b.x - other.width / 2) < 1 || Math.abs(a.y - b.y) < 1
}

// More crossings than this to a link are all the same.
const mostCrossings = 3

/**
 * What a placement costs, or `Infinity` once that is sure to be `most` or more.
 * `scaleFor` says how large a drawing with these bounds is in its picture.
 */
export const costOf = (
  { boxes, places, titles, ways }: Placement,
  links: ReadonlyArray<Wire>,
  {
    most,
    scaleFor,
    twins,
    weights
  }: {
    readonly most: number
    readonly scaleFor: (bounds: Box) => number
    readonly twins: ReadonlyArray<Twins>
    readonly weights: Weights
  }
): number => {
  const paths = Array.map(links, (link) => ({
    link,
    path: pathOf({ places }, link, ways.get(link.name) ?? [])
  }))
  const parts = Array.fromIterable(places)
  const bounds = boundsOf(
    parts,
    Array.map(paths, ({ path }) => path),
    boxes
  )
  const count = Math.max(1, links.length)
  let [back, length] = [0, 0]
  for (const { from, into, out, to } of links) {
    const [start, end] = [placeOf({ places }, from), placeOf({ places }, to)]
    const [x, y] = [end.x - start.x - from.width, end.y + into - start.y - out]
    length += Math.hypot(x, y)
    if (x < 8) {
      const below = end.y - start.y - from.height
      back += below >= 0 && below < 70 && Math.abs(end.x - start.x) < 60 ? justBelow : 1
    }
  }
  const across = Math.max(1, Math.hypot(bounds.width, bounds.height))
  const apart = Array.filter(twins, (each) => !areInLine(places, each)).length
  const cost =
    leastCost(bounds, scaleFor) +
    (weights.back * back + (weights.length * length) / across + weights.twins * apart) / count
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
  for (const [index, a] of paths.entries()) {
    for (const b of paths.slice(index + 1)) {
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

/** The placement with every link straight that can be, with nothing in its way. */
export const straightened = (placement: Placement, links: ReadonlyArray<Wire>): Placement => {
  const { places, titles, ways } = placement
  const isStraight = (link: Wire): boolean => {
    const [start, end] = [placeOf(placement, link.from), placeOf(placement, link.to)]
    return end.x > start.x + link.from.width + 20 && isClear(pathOf({ places }, link, []), places, link, titles)
  }
  const straight = new Set(
    Array.map(
      Array.filter(links, (link) => ways.has(link.name) && isStraight(link)),
      ({ name }) => name
    )
  )
  return { ...placement, ways: new Map(Array.filter(Array.fromIterable(ways), ([name]) => !straight.has(name))) }
}

/**
 * Tries a workflow in many shapes and keeps the one that is easiest to read in
 * the picture it is for. Then it makes that better by small changes: each group in
 * a shape of its own, and each node and group a little elsewhere. It does so from
 * the best in one row, in two and so on, since these are far from each other.
 */
import { Array, Order } from "effect"
import { annealed, movablesIn, type Weighed } from "./anneal.ts"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { largest } from "../lists.ts"
import { costOf, costOfPlaces, type Measures, type Placement, straightened, type Twins, type Weights } from "./cost.ts"
import { boundsOf, pathOf } from "./curves.ts"
import type { Shape } from "./flow.ts"
import { type Part, stackedHeight, type Wire } from "./graph.ts"
import { type Drawing, drawingsOf, nodesIn, type Scope } from "./groups.ts"
import type { Random } from "./moves.ts"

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
  /** Whether groups can have different shapes, and nodes be moved. */
  readonly climbs: boolean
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

const groupsOf = ({ groups }: Scope): ReadonlyArray<Scope> =>
  Array.flatMap(groups, (group) => [group, ...groupsOf(group)])

const pairOf = (one: Part, other: Part): string => `${one.id} ${other.id}`

// The twins in a group: nodes of one class that feed the same node, or are fed by
// the same one, each with the next where there are more than two.
const twinsIn = ({ nodes }: Scope, links: ReadonlyArray<Wire>): ReadonlyArray<Twins> => {
  const own = new Set(nodes)
  const alike = new Map<string, Set<Part>>()
  for (const { from, to } of links) {
    const ends = [[from, `to ${to.id}`], [to, `from ${from.id}`]] as const // prettier-ignore
    for (const [part, end] of ends) {
      if (own.has(part) && part.like !== undefined) {
        const key = `${end} ${part.like}`
        alike.set(key, (alike.get(key) ?? new Set()).add(part))
      }
    }
  }
  // Two that share more than one node count once, and two with a link between them
  // do not, since one has to be before the other.
  const seen = new Set(Array.map(links, ({ from, to }) => pairOf(from, to)))
  return Array.filter(
    Array.flatMap(Array.fromIterable(alike.values()), (parts) => {
      const all = Array.fromIterable(parts)
      return Array.zip(all, Array.drop(all, 1))
    }),
    ([one, other]) => {
      const isNew = !seen.has(pairOf(one, other)) && !seen.has(pairOf(other, one))
      seen.add(pairOf(one, other))
      return isNew
    }
  )
}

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

// How often a drawing lays out a node beyond the first two times, on its own and
// in its group: once more for each group around that one.
const nestedOf = (groups: ReadonlyArray<Scope>): number => {
  const held = Array.flatMap(groups, (group) => nodesIn(group))
  return held.length - new Set(held).size
}

// Past this many nodes and links there are fewer shapes to try, and past
// `tooMany` none with wires, since one alone can take half a minute. So a
// workflow of any size is drawn in some seconds.
const plenty = 400
const tooMany = 1_000

// How many nodes and links to draw in all, over and over, for a better drawing:
// that of a workflow with 50 nodes some hundreds of times, in most of a second.
const effort = 120_000

// The most drawings for each node and group, since a small workflow needs no more.
const perPart = 100

// How much more than the best a start can cost for one with other rows to be tried too.
const near = 0.3

interface Best extends Weighed {
  readonly placement: Placement
}

const byCost = (all: ReadonlyArray<Best>): ReadonlyArray<Best> => Array.sortWith(all, ({ cost }) => cost, Order.Number)

const foundOf = ({ drawing: { boxes }, placement: { paths, places } }: Best): Found => ({
  places,
  boxes,
  ways: new Map(
    Array.map(
      Array.filter(paths, ({ way }) => way.length > 0),
      ({ link, way }) => [link.name, way] as const
    )
  )
})

// The same numbers each time, so that a workflow always looks the same (Park and Miller's generator).
const randomFrom = (seed: number): Random => {
  let state = seed
  return (count) => {
    state = (state * 48_271) % 2_147_483_647
    return state % Math.max(1, count)
  }
}

/**
 * The best of the shapes that a style has, or none for a workflow that is too large to try any. `scaleFor` says how
 * large a drawing with these bounds is in its picture.
 */
export const search = (
  { links, scope, titles }: Workflow,
  { climbs, heights, inner, labels, rows, stacks, weights }: Style,
  scaleFor: (bounds: Box) => number
): Found | undefined => {
  const nodes = nodesIn(scope)
  const groups = groupsOf(scope)
  const size = nodes.length + links.length + nestedOf(groups)
  if (size > tooMany && !labels) {
    return undefined
  }
  const isLarge = size > plenty
  // About as high as the whole is when its nodes fill half of a picture of this shape.
  const shape =
    scaleFor({ x: 0, y: 0, width: 1, height: 100_000 }) / scaleFor({ x: 0, y: 0, width: 100_000, height: 1 })
  const area = Array.reduce(nodes, 0, (sum, { height, width }) => sum + (width + 60) * (height + 40))
  const innerHeight = heights === 0 ? Infinity : Math.sqrt(area * shape) * 0.8
  const plain: Shape = { height: innerHeight, pull: "Right", rows: 1, stacks: 0, labels }
  const draw = drawingsOf(scope, links, shape)
  const shown = labels ? [] : links
  // Without wires all that counts is how large the text is.
  const twins = labels ? [] : Array.flatMap([scope, ...groups], (each) => twinsIn(each, links))

  const measures: Measures = { scaleFor, twins, weights }

  // What a drawing costs, or nothing when that is `most` or more.
  const weighed = (drawing: Drawing, most: number): Best | undefined => {
    const boxes = Array.map(drawing.boxes, ({ box }) => box)
    // Most drawings are out by this, before their links have a way.
    const bounds = boundsOf(Array.fromIterable(drawing.places), [], boxes)
    if (costOfPlaces(drawing.places, shown, bounds, measures) >= most) {
      return undefined
    }
    const placement: Placement = {
      places: drawing.places,
      paths: Array.map(shown, (link) => {
        const way = drawing.ways.get(link.name) ?? []
        return { link, way, path: pathOf(drawing, link, way) }
      }),
      boxes,
      titles: Array.map(drawing.boxes, ({ box, index }) => ({
        x: box.x + 6,
        y: box.y + 3,
        width: Math.min(box.width, titles.get(index) ?? 0) + 6,
        height: 24
      }))
    }
    const straight = straightened(placement)
    let best: Best | undefined
    for (const each of straight === undefined ? [placement] : [straight, placement]) {
      const cost = costOf(each, shown, measures, Math.min(most, best?.cost ?? Infinity))
      if (cost < (best?.cost ?? Infinity)) {
        best = { drawing, placement: each, cost }
      }
    }
    return best
  }

  // The best of all shapes with so many rows, with every group in the same one.
  const startIn = (counts: ReadonlyArray<number>): Best | undefined => {
    let best: Best | undefined
    for (const deep of groups.length > 0 && !isLarge ? inner : Array.take(inner, 1)) {
      const own: Shape = { ...plain, stacks: deep }
      for (const pull of ["Right", "Left"] as const) {
        for (const height of heightsOf(nodes, isLarge ? Math.min(heights, 3) : heights)) {
          for (const count of counts) {
            for (const times of count === 1 && !isLarge ? stacks : Array.take(stacks, 1)) {
              const outer: Shape = { ...plain, height, pull, rows: count, stacks: times }
              const forms = new Map([
                [scope.index, outer] as const,
                ...Array.map(groups, ({ index }) => [index, own] as const)
              ])
              const drawing = draw(forms)
              // It has been tried without, unless there is nothing else.
              if (best !== undefined && (drawing.stacks < times || drawing.rows < count)) {
                break
              }
              best = weighed(drawing, best?.cost ?? Infinity) ?? best
            }
          }
        }
      }
    }
    return best
  }
  const shapesOf = (group: Scope): ReadonlyArray<Shape> =>
    Array.flatMap(heightsOf(nodesIn(group), 6), (height) =>
      Array.flatMap(["Right", "Left"] as const, (pull) =>
        Array.map(inner, (times): Shape => ({ ...plain, height, pull, stacks: times }))
      )
    )
  if (!climbs || isLarge) {
    const only = startIn(rows)
    return only === undefined ? undefined : foundOf(only)
  }
  const starts = byCost(
    Array.flatMap(rows, (count) => {
      const start = startIn([count])
      // One that is too short for so many rows is in one, again.
      return start === undefined || (start.drawing.rows !== count && count !== rows[0]) ? [] : [start]
    })
  )
  const [first] = starts
  if (first === undefined) {
    return undefined
  }
  const scopes = [scope, ...groups]
  const changes = {
    movables: movablesIn(scopes, links, first.drawing),
    shapes: Array.map(groups, (group) => [group.index, shapesOf(group)] as const),
    rows: { least: Math.min(...rows), most: Math.max(...rows) },
    random: randomFrom(1)
  }
  const improved = (start: Best, tries: number, heat: number): Best =>
    annealed(start, (forms, most) => weighed(draw(forms), most), {
      ...changes,
      tries,
      heat: { first: heat, last: 0.003 }
    })
  const close = Array.filter(starts, ({ cost }) => cost < first.cost + near)
  // When it is not clear how many rows are best, half of the drawings are to find that out.
  const all = Math.min(effort / size, perPart * changes.movables.length)
  const tries = close.length === 1 ? 0 : all / 2
  const tops = byCost(Array.map(close, (start) => improved(start, tries / close.length, 0.02)))
  return foundOf(improved(tops[0] ?? first, all - tries, 0.015))
}

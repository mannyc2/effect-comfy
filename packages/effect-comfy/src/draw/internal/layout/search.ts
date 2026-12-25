/**
 * Tries a workflow in many shapes and keeps the one that is easiest to read in
 * the picture it is for. Then it climbs from there: each group in shapes of its
 * own, and each node and group a little elsewhere, for as long as that helps. It
 * does so from the best in one row, in two and so on, since no step leads from one
 * of those to another.
 */
import { Array, Order } from "effect"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { largest } from "../lists.ts"
import { costOf, leastCost, type Placement, straightened, type Twins, type Weights } from "./cost.ts"
import { boundsOf } from "./curves.ts"
import type { Shape } from "./flow.ts"
import { type Nudge, type Part, stackedHeight, type Wire } from "./graph.ts"
import { type Drawing, drawingsOf, partIdOf, type Scope } from "./groups.ts"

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

const nodesOf = ({ groups, nodes }: Scope): ReadonlyArray<Part> => [
  ...nodes,
  ...Array.flatMap(groups, (group) => nodesOf(group))
]

const groupsOf = ({ groups }: Scope): ReadonlyArray<Scope> =>
  Array.flatMap(groups, (group) => [group, ...groupsOf(group)])

// The twins in a group, each with the next where there are more than two. One
// that feeds the other has to be before it.
const twinsIn = ({ nodes }: Scope, links: ReadonlyArray<Wire>): ReadonlyArray<Twins> => {
  const own = new Set(nodes)
  const isFeeding = (one: Part, other: Part): boolean =>
    Array.some(links, ({ from, to }) => (from === one && to === other) || (from === other && to === one))
  const feeding = new Map<Part, Map<string, Array<Part>>>()
  for (const { from, to } of links) {
    if (own.has(from) && from.like !== undefined) {
      const known = feeding.get(to) ?? new Map<string, Array<Part>>()
      const alike = known.get(from.like) ?? []
      if (!alike.includes(from)) {
        alike.push(from)
      }
      feeding.set(to, known.set(from.like, alike))
    }
  }
  return Array.filter(
    Array.flatMap(Array.fromIterable(feeding.values()), (known) =>
      Array.flatMap(Array.fromIterable(known.values()), (alike) => Array.zip(alike, Array.drop(alike, 1)))
    ),
    ([one, other]) => !isFeeding(one, other)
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
  const held = Array.flatMap(groups, (group) => nodesOf(group))
  return held.length - new Set(held).size
}

// Past this many nodes and links there are fewer shapes to try, and past
// `tooMany` none with wires, since one alone can take half a minute. So a
// workflow of any size is drawn in some seconds.
const plenty = 400
const tooMany = 1_000

// How many nodes and links the climb can draw in all, over and over: some
// hundreds of drawings of a workflow with 50 nodes, which take half a second.
const effort = 80_000

// How much more than the best a start can cost for the climb to go from there too.
const near = 0.3

// Where to try a part: in the column before or after its own, and a little or a
// lot above or below where its wires run level.
const nudges: ReadonlyArray<Nudge> = [
  { right: -1, up: 0 },
  { right: 1, up: 0 },
  { right: 0, up: 80 },
  { right: 0, up: -80 },
  { right: 0, up: 400 },
  { right: 0, up: -400 },
  { right: 0, up: 0, joins: "Below" },
  { right: 0, up: 0, joins: "Above" }
]

// How much better a drawing has to be for a group to have a shape of its own, or
// a part to be moved, so that what is alike stays so without a reason.
const worth = 0.01

const unmoved: Nudge = { right: 0, up: 0 }

// How all is laid out: what is in no group, with the groups, and each group.
interface Choice {
  readonly outer: Shape
  readonly groups: ReadonlyMap<number, Shape>
}

interface Best extends Choice {
  readonly found: Found
  readonly rows: number
  readonly cost: number
}

const byCost = (all: ReadonlyArray<Best>): ReadonlyArray<Best> => Array.sortWith(all, ({ cost }) => cost, Order.Number)

/**
 * The best of the shapes that a style has, or none for a workflow that is too large to try any. `scaleFor` says how
 * large a drawing with these bounds is in its picture.
 */
export const search = (
  { links, scope, titles }: Workflow,
  { climbs, heights, inner, labels, rows, stacks, weights }: Style,
  scaleFor: (bounds: Box) => number
): Found | undefined => {
  const nodes = nodesOf(scope)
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
  const plain: Shape = { height: innerHeight, pull: "Right", rows: 1, stacks: 0, labels, nudges: new Map() }
  const draw = drawingsOf(scope, links, shape)
  const shown = labels ? [] : links
  // Without wires all that counts is how large the text is.
  const twins = labels ? [] : Array.flatMap([scope, ...groups], (each) => twinsIn(each, links))
  let best: Best | undefined

  const consider = (drawing: Drawing, choice: Choice, gain = 0): void => {
    const most = best === undefined ? Infinity : best.cost - gain
    const boxes = Array.map(drawing.boxes, ({ box }) => box)
    const parts = Array.fromIterable(drawing.places)
    if (leastCost(boundsOf(parts, [], boxes), scaleFor) >= most) {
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
      const cost = costOf({ ...placement, ways }, shown, { most, scaleFor, twins, weights })
      if (best === undefined || cost < Math.min(most, best.cost)) {
        best = { ...choice, found: { places, boxes: drawing.boxes, ways }, rows: drawing.rows, cost }
      }
    }
  }

  // All shapes of the whole, with the groups in these.
  const sweep = (own: Choice["groups"], counts: ReadonlyArray<number>): void => {
    const drawn = draw(own)
    for (const pull of ["Right", "Left"] as const) {
      for (const height of heightsOf(nodes, isLarge ? Math.min(heights, 3) : heights)) {
        for (const count of counts) {
          for (const times of count === 1 && !isLarge ? stacks : Array.take(stacks, 1)) {
            const outer: Shape = { ...plain, height, pull, rows: count, stacks: times }
            const drawing = drawn(outer)
            // It has been tried without, unless there is nothing else.
            if (best !== undefined && (drawing.stacks < times || drawing.rows < count)) {
              break
            }
            consider(drawing, { outer, groups: own })
          }
        }
      }
    }
  }
  // The best with so many rows, and with nothing yet that has a shape of its own.
  const startIn = (counts: ReadonlyArray<number>): Best | undefined => {
    best = undefined
    for (const times of groups.length > 0 && !isLarge ? inner : Array.take(inner, 1)) {
      sweep(new Map(Array.map(groups, ({ index }) => [index, { ...plain, stacks: times }] as const)), counts)
    }
    return best
  }
  if (!climbs || isLarge) {
    return startIn(rows)?.found
  }

  let left = effort / size
  // The best so far with another shape for a group, or for the whole.
  const attempt = (group: Scope | undefined, change: (own: Shape) => Shape): void => {
    if (best === undefined || left <= 0) {
      return
    }
    left -= 1
    const { groups: own, outer, rows: count } = best
    const choice: Choice =
      group === undefined
        ? { outer: change(outer), groups: own }
        : { outer, groups: new Map(own).set(group.index, change(own.get(group.index) ?? plain)) }
    const drawing = draw(choice.groups)(choice.outer)
    if (drawing.rows === count) {
      consider(drawing, choice, worth)
    }
  }
  const reshape = (): void => {
    for (const group of groups) {
      for (const height of heightsOf(nodesOf(group), 4)) {
        for (const pull of ["Right", "Left"] as const) {
          for (const times of inner) {
            attempt(group, (own) => ({ ...own, height, pull, stacks: times }))
          }
        }
      }
    }
    if (best !== undefined && groups.length > 0) {
      sweep(best.groups, [best.rows])
    }
  }
  // Whether some part is better a little elsewhere.
  const climb = (): boolean => {
    const before = best?.cost ?? 0
    for (const group of [undefined, ...groups]) {
      const own = group ?? scope
      for (const id of [
        ...Array.map(own.nodes, (node) => node.id),
        ...Array.map(own.groups, (each) => partIdOf(each))
      ]) {
        for (const { joins, right, up } of nudges) {
          attempt(group, (from) => {
            const now = from.nudges.get(id) ?? unmoved
            // The same once more takes it out again.
            const next = joins === undefined ? now.joins : joins === now.joins ? undefined : joins
            const nudge = { right: now.right + right, up: now.up + up, joins: next }
            return { ...from, nudges: new Map(from.nudges).set(id, nudge) }
          })
        }
      }
    }
    return left > 0 && (best?.cost ?? 0) < before
  }
  const found = Array.flatMap(rows, (count) => {
    const each = startIn([count])
    return each === undefined ? [] : [each]
  })
  // One that is too short for so many rows is in one, again.
  const starts = byCost(Array.dedupeWith(found, (one, other) => one.rows === other.rows))
  const least = starts[0]?.cost ?? 0
  const tops = Array.map(
    Array.filter(starts, ({ cost }) => cost < least + near),
    (start): Best => {
      best = start
      let isBetter = true
      // A group can be better in another shape once parts have moved.
      while (isBetter) {
        const before = best.cost
        reshape()
        while (climb()) {
          // Until no step helps.
        }
        isBetter = left > 0 && best.cost < before
      }
      return best
    }
  )
  return byCost(tops)[0]?.found
}

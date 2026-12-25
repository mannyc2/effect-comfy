/**
 * Lays out what is in each group on its own, the innermost first, and then the
 * group as one part of what it is in. A wire that leaves a group or comes into
 * it has a place at its edge, and a lane from there past the nodes in its way.
 */
import { Array, Number } from "effect"
import type { Bend, Box, Point } from "../../WorkflowView.ts"
import { at, largest } from "../lists.ts"
import { flow, type Shape } from "./flow.ts"
import { cornerOf, lane, movedBy, type Part, type Plan, placeOf, right, shifted, type Wire } from "./graph.ts"
import { type Arrangements, inLots, type Known } from "./lots.ts"

/** The space inside the edge of a group, and that for its title at the top. */
const padding = 14
const title = 34

/** The nodes of a workflow in their groups. A group is at least as wide as its title. */
export interface Scope {
  readonly index: number
  readonly least: number
  readonly nodes: ReadonlyArray<Part>
  readonly groups: ReadonlyArray<Scope>
}

/** The id of the part that a group is in what it is in. */
export const partIdOf = ({ index }: Scope): string => `group ${index}`

/** Where the nodes and groups of a workflow are, and the ways of the links that bend. */
export interface Drawing {
  readonly places: ReadonlyMap<Part, Point>
  readonly boxes: ReadonlyArray<{ readonly index: number; readonly box: Box }>
  readonly ways: ReadonlyMap<string, ReadonlyArray<Bend>>
  readonly rows: number
  readonly stacks: number
  /** How each group is arranged, and what is in none, by its index. */
  readonly arrangements: ReadonlyMap<number, Arrangements>
}

/** The shape or the arrangement of each group, and of what is in none, by its index. */
export type Forms = ReadonlyMap<number, Shape | Arrangements>

// A group that is laid out, as one part. Its ways are from its top left corner.
// A wire that leaves is known by its output, since those of one leave together,
// and has a way from its node to the edge. One that comes in has one from there.
interface Inner extends Drawing {
  readonly index: number
  readonly part: Part
  readonly inner: ReadonlyArray<Inner>
  readonly exits: ReadonlyMap<string, { readonly y: number; readonly way: ReadonlyArray<Bend> }>
  readonly entries: ReadonlyMap<string, number>
  readonly arrivals: ReadonlyMap<string, ReadonlyArray<Bend>>
}

type Places = Pick<Plan, "places">

/** The nodes in a scope and in the groups there. */
export const nodesIn = ({ groups, nodes }: Scope): ReadonlyArray<Part> => [
  ...nodes,
  ...Array.flatMap(groups, (group) => nodesIn(group))
]

const movedWay = (way: ReadonlyArray<Bend>, by: Point): ReadonlyArray<Bend> =>
  Array.map(way, (bend) => movedBy(bend, by))

const onePerOutput = (links: ReadonlyArray<Wire>): ReadonlyArray<Wire> => [
  ...new Map(Array.map(links, (link) => [link.source, link] as const)).values()
]

// What a scope is made of, whatever shape that has: the group here that each node
// is in, if any, and the links that stay, leave and arrive.
interface Joints {
  readonly scope: Scope
  readonly inner: ReadonlyArray<Joints>
  readonly holders: ReadonlyMap<Part, number>
  readonly staying: ReadonlyArray<Wire>
  readonly leaving: ReadonlyArray<Wire>
  readonly arriving: ReadonlyArray<Wire>
}

const jointsOf = (scope: Scope, links: ReadonlyArray<Wire>): Joints => {
  const holders = new Map(
    Array.flatMap(scope.groups, (group, index) => Array.map(nodesIn(group), (node) => [node, index] as const))
  )
  const own = new Set([...scope.nodes, ...holders.keys()])
  const isBetween = ({ from, to }: Wire): boolean => {
    const [start, end] = [holders.get(from), holders.get(to)]
    return start === undefined || end === undefined ? from !== to : start !== end
  }
  return {
    scope,
    inner: Array.map(scope.groups, (group) => jointsOf(group, links)),
    holders,
    staying: Array.filter(links, (link) => own.has(link.from) && own.has(link.to) && isBetween(link)),
    leaving: onePerOutput(Array.filter(links, ({ from, to }) => own.has(from) && !own.has(to))),
    arriving: Array.filter(links, ({ from, to }) => !own.has(from) && own.has(to))
  }
}

// The parts of a scope whose groups are laid out, and the wire between two of them for each link.
const contentOf = ({ holders, scope }: Joints, inner: ReadonlyArray<Inner>) => {
  const holderOf = (node: Part): Inner | undefined => at(inner, holders.get(node) ?? -1)
  const outOf = (link: Wire): Pick<Wire, "from" | "out"> => {
    const holder = holderOf(link.from)
    return holder === undefined
      ? { from: link.from, out: link.out }
      : { from: holder.part, out: holder.exits.get(link.source)?.y ?? 0 }
  }
  const intoOf = (link: Wire): Pick<Wire, "to" | "into"> => {
    const holder = holderOf(link.to)
    return holder === undefined
      ? { to: link.to, into: link.into }
      : { to: holder.part, into: holder.entries.get(link.source) ?? 0 }
  }
  // The way from the node a link comes from to the edge of the group here that it is in.
  const wayOut = (link: Wire, plan: Places): ReadonlyArray<Bend> => {
    const holder = holderOf(link.from)
    const exit = holder?.exits.get(link.source)
    return holder === undefined || exit === undefined
      ? []
      : movedWay([...exit.way, { x: holder.part.width, y: exit.y, angle: right }], placeOf(plan, holder.part))
  }
  const wayIn = (link: Wire, plan: Places): ReadonlyArray<Bend> => {
    const holder = holderOf(link.to)
    return holder === undefined
      ? []
      : movedWay(
          [{ x: 0, y: holder.entries.get(link.source) ?? 0, angle: right }, ...(holder.arrivals.get(link.name) ?? [])],
          placeOf(plan, holder.part)
        )
  }
  return {
    parts: [...scope.nodes, ...Array.map(inner, ({ part }) => part)],
    wireOf: (link: Wire): Wire => ({ ...link, ...outOf(link), ...intoOf(link) }),
    outOf,
    intoOf,
    wayOut,
    wayIn,
    // Everything in the groups here, once those have their places.
    spread: (plan: Places): Pick<Drawing, "places" | "boxes" | "ways"> => ({
      places: new Map([
        ...Array.map(scope.nodes, (node) => [node, placeOf(plan, node)] as const),
        ...Array.flatMap(inner, ({ part, places }) =>
          Array.map(Array.fromIterable(places), ([node, place]) => [node, movedBy(place, placeOf(plan, part))] as const)
        )
      ]),
      boxes: Array.flatMap(inner, ({ boxes, index, part }) => [
        { index, box: { ...placeOf(plan, part), width: part.width, height: part.height } },
        ...Array.map(boxes, (each) => ({ ...each, box: movedBy(each.box, placeOf(plan, part)) }))
      ]),
      ways: new Map(
        Array.flatMap(inner, ({ part, ways }) =>
          Array.map(Array.fromIterable(ways), ([name, way]) => [name, movedWay(way, placeOf(plan, part))] as const)
        )
      )
    }),
    stacks: Number.sumAll(Array.map(inner, ({ stacks }) => stacks))
  }
}

// The ports on one side of a group, by the output whose wires cross there.
const portsFor = (pinned: "First" | "Last", links: ReadonlyArray<Wire>): ReadonlyMap<string, Part> =>
  new Map(
    Array.map(links, ({ source }): readonly [string, Part] => [
      source,
      { id: source, kind: "Port", width: 0, height: lane.height, pinned, was: { x: 0, y: 0 } }
    ])
  )

const exitName = ({ source }: Wire): string => `> ${source}`

const laidGroup = (joints: Joints, inner: ReadonlyArray<Inner>, form: Shape | Arrangements): Inner => {
  const content = contentOf(joints, inner)
  const { arriving, leaving, scope, staying } = joints
  const isLinked = !("labels" in form && form.labels)
  const [first, last] = [portsFor("First", isLinked ? arriving : []), portsFor("Last", isLinked ? leaving : [])]
  const middle = lane.height / 2
  const wires = [
    ...Array.map(staying, (link) => content.wireOf(link)),
    ...Array.flatMap(leaving, (link) => {
      const to = last.get(link.source)
      return to === undefined ? [] : [{ ...link, ...content.outOf(link), to, into: middle, name: exitName(link) }]
    }),
    ...Array.flatMap(arriving, (link) => {
      const from = first.get(link.source)
      return from === undefined ? [] : [{ ...link, ...content.intoOf(link), from, out: middle }]
    })
  ]
  const { arrangement, rows, stacks, ...own } = flow(
    [...content.parts, ...first.values(), ...last.values()],
    wires,
    "height" in form
      ? { ...form, height: largest(content.parts, form.height, ({ height }) => height) }
      : (form[0] ?? [])
  )
  // The ports are at the edges, however far from the nodes the plan has them.
  const x = Array.reduce(content.parts, Infinity, (least, part) => Math.min(least, placeOf(own, part).x))
  const end = Array.reduce(content.parts, 0, (most, part) => Math.max(most, placeOf(own, part).x + part.width))
  const width = Math.max(scope.least, end - x + 2 * padding)
  const plan = shifted(own, { x: (width - (end - x)) / 2 - x, y: title })
  const wayOf = (name: string): ReadonlyArray<Bend> => plan.ways.get(name) ?? []
  const portY = (port: Part): number => placeOf(plan, port).y + middle
  const inside = content.spread(plan)
  return {
    ...inside,
    index: scope.index,
    part: {
      id: partIdOf(scope),
      kind: "Whole",
      width,
      height: plan.height + title + padding,
      pinned: "No",
      was: cornerOf(content.parts)
    },
    inner,
    arrangements: new Map([
      ...Array.flatMap(inner, ({ arrangements }) => Array.fromIterable(arrangements)),
      // The same list when it is given one, since what is known of a group is by that.
      [scope.index, "height" in form ? [arrangement] : form] as const
    ]),
    ways: new Map([
      ...inside.ways,
      ...Array.map(
        staying,
        (link) =>
          [link.name, [...content.wayOut(link, plan), ...wayOf(link.name), ...content.wayIn(link, plan)]] as const
      )
    ]),
    exits: new Map(
      Array.flatMap(leaving, (link) => {
        const port = last.get(link.source)
        const way = [...content.wayOut(link, plan), ...wayOf(exitName(link))]
        return port === undefined ? [] : [[link.source, { y: portY(port), way }] as const]
      })
    ),
    entries: new Map(Array.map(Array.fromIterable(first), ([source, port]) => [source, portY(port)] as const)),
    arrivals: new Map(
      Array.map(arriving, (link) => [link.name, [...wayOf(link.name), ...content.wayIn(link, plan)]] as const)
    ),
    rows,
    stacks: stacks + content.stacks
  }
}

// For a group that has no form of its own.
const anyShape: Shape = { height: Infinity, pull: "Right", rows: 1, stacks: 0, labels: false }

/**
 * What lays out a workflow with each group in the form that is given for it. A
 * group whose form and those of the groups in it are the same objects again is not
 * laid out again.
 */
export const drawingsOf = (scope: Scope, links: ReadonlyArray<Wire>, picture: number): ((forms: Forms) => Drawing) => {
  const all = jointsOf(scope, links)
  const known = new Map<Joints, WeakMap<Shape | Arrangements, Inner>>()
  const lots: Known = new WeakMap()
  const layGroup = (joints: Joints, forms: Forms): Inner => {
    const form = forms.get(joints.scope.index) ?? anyShape
    const inner = Array.map(joints.inner, (each) => layGroup(each, forms))
    const own = known.get(joints) ?? new WeakMap<Shape | Arrangements, Inner>()
    known.set(joints, own)
    const before = own.get(form)
    if (before !== undefined && Array.every(inner, (each, index) => each === before.inner[index])) {
      return before
    }
    const now = laidGroup(joints, inner, form)
    own.set(form, now)
    return now
  }
  return (forms) => {
    const inner = Array.map(all.inner, (each) => layGroup(each, forms))
    const content = contentOf(all, inner)
    const plan = inLots(
      content.parts,
      Array.map(all.staying, (link) => content.wireOf(link)),
      forms.get(scope.index) ?? anyShape,
      { known: lots, picture }
    )
    const inside = content.spread(plan)
    const ways = Array.map(all.staying, (link) => {
      const way = [...content.wayOut(link, plan), ...(plan.ways.get(link.name) ?? []), ...content.wayIn(link, plan)]
      return [link.name, way] as const
    })
    return {
      ...inside,
      ways: new Map(Array.filter([...inside.ways, ...ways], ([, way]) => Array.isReadonlyArrayNonEmpty(way))),
      rows: plan.rows,
      stacks: plan.stacks,
      arrangements: new Map([
        ...Array.flatMap(inner, ({ arrangements }) => Array.fromIterable(arrangements)),
        [scope.index, plan.arrangements] as const
      ])
    }
  }
}

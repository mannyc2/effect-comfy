/**
 * What two runs link differently: the nodes that only one of them has, or that are
 * in each other's place.
 *
 * What can be undone by itself is a group. A LoRA, and a second pass that reads
 * the LoRA's model, are two: the second pass can stay without the LoRA, since the
 * first one shows which model it reads then.
 */
import { Array, Function, Order, Record } from "effect"
import type { NodeRef, NodeWithHelpers } from "../RunHistory.ts"
import { type Spot, upstream } from "./facts.ts"
import { stuffOf } from "./inputs.ts"
import { mineIn, otherOf, ownOf, type Pairs, theirsIn } from "./pairing.ts"
import type { Link, Shape } from "./shapes.ts"

/** An input that nodes of a group feed. */
export interface Reading extends NodeRef, Spot {
  /**
   * An input of a node in both. What the other run has there is what this one has without the group.
   * It is the input itself, unless its node is one that only the run itself has.
   */
  readonly like: Spot
}

export interface Group {
  readonly own: ReadonlyArray<NodeWithHelpers>
  readonly other: ReadonlyArray<NodeWithHelpers>
  /** There are none when nothing else reads from the nodes. */
  readonly readers: ReadonlyArray<Reading>
  /** Whether they were put in between: what the run without them has in their place goes through them. */
  readonly isBetween: boolean
}

/** Nodes that something goes through, one after the other. */
type Line = Pick<Group, "isBetween"> & { readonly nodes: ReadonlyArray<NodeWithHelpers> }

/** The same for one of the inputs that they feed. */
type Way = Pick<Group, "isBetween"> & { readonly ids: ReadonlySet<string> }

/** Which of two runs: the one in question, or the one that it is held against. */
export type Side = "other" | "own"

/** One of the two runs, and the nodes that only it has. */
interface View {
  readonly side: Side
  readonly shape: Shape
  readonly only: ReadonlySet<string>
}

/** Both of them. */
interface Views {
  readonly own: View
  readonly other: View
}

/** An input of a node in both that a node in only one of them feeds, and what each run has there. */
interface Fed extends Spot {
  readonly classType: string
  readonly own: Link | undefined
  readonly other: Link | undefined
}

/** A node that only one of the runs has, reading from a head that it is not there for. */
interface Crossing extends NodeRef, Spot {
  readonly head: string
  readonly slot: number
}

/** All that a node needs of what only its run has, itself among it. Another head and what that needs are not in there. */
interface Reach {
  readonly cone: ReadonlySet<string>
  readonly crossings: ReadonlyArray<Crossing>
}

/** A node that only one of the runs has, and that nodes in both read from. */
interface Head extends Reach {
  readonly name: string
  readonly view: View
  readonly id: string
  readonly feeds: ReadonlyArray<Fed>
}

const nameOf = (side: Side, id: string): string => `${side} ${id}`

const linkOf = ({ other, own }: Fed, side: Side): Link | undefined => (side === "own" ? own : other)

export const acrossFrom = (side: Side): Side => (side === "own" ? "other" : "own")

const classOf = ({ byId }: Shape, id: string): string => byId.get(id)?.classType ?? ""

const linksOf = ({ byId }: Shape, id: string): ReadonlyArray<readonly [input: string, link: Link]> =>
  Array.fromIterable(byId.get(id)?.links ?? [])

const reachOf = ({ only, shape, side }: View, end: string, heads: ReadonlySet<string>): Reach => {
  const cone = new Set<string>()
  const crossings = Array.empty<Crossing>()
  const open = [end]
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    for (const [input, [source, slot]] of cone.has(id) ? [] : linksOf(shape, id)) {
      if (heads.has(source) && source !== end) {
        crossings.push({ node: id, classType: classOf(shape, id), input, head: nameOf(side, source), slot })
      } else if (only.has(source)) {
        open.push(source)
      }
    }
    cone.add(id)
  }
  return { cone, crossings }
}

const headsOf = (view: View, fed: ReadonlyArray<Fed>): ReadonlyArray<Head> => {
  const sourceOf = (each: Fed): string => linkOf(each, view.side)?.[0] ?? ""
  const feeds = Array.groupBy(
    Array.filter(fed, (each) => view.only.has(sourceOf(each))),
    (each) => sourceOf(each)
  )
  const ids = new Set(Record.keys(feeds))
  return Array.map(Record.toEntries(feeds), ([id, its]) => ({
    name: nameOf(view.side, id),
    view,
    id,
    feeds: its,
    ...reachOf(view, id, ids)
  }))
}

const isSame = (one: Link | undefined, two: Link | undefined): boolean => one?.[0] === two?.[0] && one?.[1] === two?.[1]

// An input that tells what the other run has in the place of one of a head's outputs. None when two of
// them tell different things.
const insteadOf = ({ feeds, view: { side } }: Head, slot: number): Fed | undefined => {
  const across = acrossFrom(side)
  const [first, ...others] = Array.filter(feeds, (each) => linkOf(each, side)?.[1] === slot)
  return first !== undefined && Array.every(others, (each) => isSame(linkOf(each, across), linkOf(first, across)))
    ? first
    : undefined
}

/** Puts together what belongs together. Two are when they have the same root. */
const joining = () => {
  const next = new Map<string, string>()
  const rootOf = (name: string): string => {
    let at = name
    for (let to = next.get(at); to !== undefined; to = next.get(at)) {
      at = to
    }
    return at
  }
  const join = (one: string, two: string) => {
    const [to, from] = [rootOf(one), rootOf(two)]
    if (to !== from) {
      next.set(from, to)
    }
  }
  return { rootOf, join }
}

// -----------------------------------------------------------------------------
// Which of the nodes are there for the others
// -----------------------------------------------------------------------------

const inOrder = ({ byId }: Shape, ids: Iterable<string>): ReadonlyArray<string> =>
  Array.sortWith(Array.fromIterable(ids), (id) => byId.get(id)?.rank ?? 0, Order.Number)

/** The nodes among these that something goes through which comes by such a link. */
const passing = (shape: Shape, among: ReadonlySet<string>, isFrom: (link: Link) => boolean): ReadonlySet<string> => {
  const found = new Set<string>()
  for (const id of inOrder(shape, among)) {
    if (Array.some(linksOf(shape, id), ([, link]) => found.has(link[0]) || isFrom(link))) {
      found.add(id)
    }
  }
  return found
}

/** Nodes, each with the others among these that are there for it: an upscaler, with the loader of its model. */
const withHelpers = (
  shape: Shape,
  among: ReadonlySet<string>,
  line: ReadonlyArray<string>
): ReadonlyArray<NodeWithHelpers> => {
  const known = new Set(line)
  const refOf = (id: string): NodeRef => ({ node: id, classType: classOf(shape, id) })
  return Array.map(line, (id) => {
    const helpers = Array.empty<string>()
    const open = [id]
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      for (const [, [source]] of linksOf(shape, at)) {
        if (among.has(source) && !known.has(source)) {
          known.add(source)
          helpers.push(source)
          open.push(source)
        }
      }
    }
    return { ...refOf(id), helpers: Array.map(helpers, (each) => refOf(each)) }
  })
}

// -----------------------------------------------------------------------------
// Groups
// -----------------------------------------------------------------------------

const union = (sets: ReadonlyArray<ReadonlySet<string>>): ReadonlySet<string> =>
  new Set(Array.flatMap(sets, (each) => Array.fromIterable(each)))

/**
 * The nodes that change what an input gets that a head feeds, among those that lead to it.
 *
 * What the other run has there goes through them when they were put in between. If it
 * does not, they are all that what it gets instead goes through: the loader of
 * another model, and a LoRA for it.
 */
const wayTo = (pairs: Pairs, { id, view }: Head, leading: ReadonlySet<string>, each: Fed): Way => {
  const { shape, side } = view
  const [theirs = "", slot] = linkOf(each, acrossFrom(side)) ?? []
  const before = side === "own" ? ownOf(pairs, theirs) : otherOf(pairs, theirs)
  const between = passing(shape, leading, ([source, from]) => source === before?.id && from === slot)
  if (between.size > 0) {
    return { ids: between, isBetween: true }
  }
  const stuff = stuffOf(each.input)
  const ids = upstream(shape.byId, [id], (input, source) => leading.has(source) && stuffOf(input) === stuff)
  return { ids, isBetween: false }
}

/**
 * The nodes that change what the rest of the workflow gets from these heads.
 *
 * Each input goes for itself. A LoRA for another model can still be put in between for
 * the text encoder, which is the one that both runs have.
 */
const lineOf = (pairs: Pairs, heads: ReadonlyArray<Head>): Line => {
  const [first] = heads
  if (first === undefined) {
    return { nodes: [], isBetween: false }
  }
  const { shape } = first.view
  const cone = union(Array.map(heads, (head) => head.cone))
  const ways = Array.flatMap(heads, (head) => {
    const leading = upstream(shape.byId, [head.id], (_, source) => cone.has(source))
    return Array.map(head.feeds, (each) => wayTo(pairs, head, leading, each))
  })
  return {
    nodes: withHelpers(shape, cone, inOrder(shape, union(Array.map(ways, ({ ids }) => ids)))),
    isBetween: Array.every(ways, ({ isBetween }) => isBetween)
  }
}

const groupsOf = (pairs: Pairs, { other, own }: Views, fed: ReadonlyArray<Fed>): ReadonlyArray<Group> => {
  const mine = headsOf(own, fed)
  const heads = [...mine, ...headsOf(other, fed)]
  const byName = new Map(Array.map(heads, (head) => [head.name, head]))
  const { join, rootOf } = joining()
  for (const each of fed) {
    if (own.only.has(each.own?.[0] ?? "") && other.only.has(each.other?.[0] ?? "")) {
      join(nameOf("own", each.own?.[0] ?? ""), nameOf("other", each.other?.[0] ?? ""))
    }
  }
  const insteadAt = ({ head, slot }: Crossing): Fed | undefined => {
    const its = byName.get(head)
    return its === undefined ? undefined : insteadOf(its, slot)
  }
  for (const { crossings, name } of heads) {
    for (const each of crossings) {
      // What it would read without the other one is not known, so they only go together.
      if (insteadAt(each) === undefined) {
        join(each.head, name)
      }
    }
  }

  // What nothing else reads from only gives a result of its own.
  const needed = union(Array.map(mine, ({ cone }) => cone))
  const ids = new Set(Array.map(mine, ({ id }) => id))
  const ends = Array.flatMap(Array.fromIterable(own.only), (id) =>
    needed.has(id) || pairs.own.readers.has(id) ? [] : [{ name: nameOf("own", id), id, ...reachOf(own, id, ids) }]
  )
  for (const { cone, name } of ends) {
    for (const id of cone) {
      if (!needed.has(id)) {
        join(name, nameOf("own", id))
      }
    }
  }

  const readersOf = (its: ReadonlyArray<Head>): ReadonlyArray<Reading> => {
    const names = new Set(Array.map(its, ({ name }) => name))
    const read = Array.flatMap(its, ({ feeds }) =>
      Array.map(feeds, ({ classType, input, node }): Reading => ({ node, classType, input, like: { node, input } }))
    )
    // Another one that only the run itself has, and that can stay without these.
    const crossing = Array.flatMap([...mine, ...ends], ({ crossings, name }) =>
      names.has(name)
        ? []
        : Array.flatMap(crossings, (each): ReadonlyArray<Reading> => {
            const like = names.has(each.head) ? insteadAt(each) : undefined
            return like === undefined
              ? []
              : [
                  {
                    node: each.node,
                    classType: each.classType,
                    input: each.input,
                    like: { node: like.node, input: like.input }
                  }
                ]
          })
    )
    return Array.dedupeWith([...read, ...crossing], (one, two) => one.node === two.node && one.input === two.input)
  }
  return [
    ...Array.map(Record.values(Array.groupBy(heads, ({ name }) => rootOf(name))), (its): Group => {
      const lineIn = (side: Side): Line =>
        lineOf(
          pairs,
          Array.filter(its, ({ view }) => view.side === side)
        )
      const [mineOnly, theirsOnly] = [lineIn("own"), lineIn("other")]
      return {
        own: mineOnly.nodes,
        other: theirsOnly.nodes,
        readers: readersOf(its),
        isBetween: mineOnly.isBetween || theirsOnly.isBetween
      }
    }),
    ...Array.map(Record.values(Array.groupBy(ends, ({ name }) => rootOf(name))), (its): Group => {
      const cone = union(Array.map(its, (end) => end.cone))
      const after = Array.fromIterable(passing(pairs.own, cone, ([id]) => !cone.has(id)))
      const line = after.length > 0 ? after : Array.map(its, ({ id }) => id)
      return { own: withHelpers(pairs.own, cone, line), other: [], readers: [], isBetween: false }
    })
  ]
}

// By id, the run's own nodes that are there instead of one of the other's. Only where it is one for one.
const swapsOf = (views: Views, fed: ReadonlyArray<Fed>): ReadonlyMap<string, string> => {
  const all = Array.flatMap(fed, ({ other, own }) =>
    own !== undefined && other !== undefined && views.own.only.has(own[0]) && views.other.only.has(other[0])
      ? [[own[0], other[0]] as const]
      : []
  )
  return new Map(
    Array.filter(all, ([own, other]) => Array.every(all, (each) => (each[0] === own) === (each[1] === other)))
  )
}

/** What two runs link differently. */
export interface Rewired {
  readonly groups: ReadonlyArray<Group>
  /** By id, the run's own nodes that are there instead of one of the other's, and which one that is. */
  readonly swaps: ReadonlyMap<string, string>
  /**
   * The nodes in both for which an id in a link does not say all: they read from a node that only one of
   * the runs has, or that has another id in the other. Each with those of its inputs that groups feed.
   */
  readonly readers: ReadonlyMap<string, ReadonlySet<string>>
}

/** What two runs link differently. */
export const rewiredOf = Function.memoize((pairs: Pairs): Rewired => {
  const own: View = { side: "own", shape: pairs.own, only: mineIn(pairs) }
  const other: View = { side: "other", shape: pairs.other, only: theirsIn(pairs) }
  const fed = Array.empty<Fed>()
  const readers = new Map<string, ReadonlySet<string>>()
  for (const { classType, id, links } of pairs.own.places) {
    const twin = otherOf(pairs, id)
    const inputs = new Set<string>()
    let isMoved = false
    for (const input of twin === undefined ? [] : new Set([...links.keys(), ...twin.links.keys()])) {
      const [link, theirLink] = [links.get(input), twin?.links.get(input)]
      const [source, theirSource] = [link?.[0] ?? "", theirLink?.[0] ?? ""]
      if (own.only.has(source) || other.only.has(theirSource)) {
        inputs.add(input)
        fed.push({ node: id, classType, input, own: link, other: theirLink })
      }
      isMoved ||= source !== theirSource || otherOf(pairs, source)?.id !== source
    }
    if (isMoved || inputs.size > 0) {
      readers.set(id, inputs)
    }
  }
  const views = { own, other }
  return { groups: groupsOf(pairs, views, fed), swaps: swapsOf(views, fed), readers }
})

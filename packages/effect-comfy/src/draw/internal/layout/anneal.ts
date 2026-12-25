/**
 * Makes a drawing easier to read by one small change after another. It keeps what
 * is better, and at first also what is a little worse, since the way to a good
 * drawing often leads past such ones. That is known as simulated annealing.
 */
import { Array, Equal } from "effect"
import { at } from "../lists.ts"
import type { Arrangement, Shape } from "./flow.ts"
import type { Wire } from "./graph.ts"
import { type Drawing, type Forms, nodesIn, partIdOf, type Scope } from "./groups.ts"
import type { Arrangements } from "./lots.ts"
import { elsewhere, joined, type Random, recut, type Ties } from "./moves.ts"

/** A drawing, and how hard it is to read. */
export interface Weighed {
  readonly drawing: Drawing
  readonly cost: number
}

/** A node or group that can be moved: its id, the group that it is in and which lot of that, and what it is tied to. */
interface Movable {
  readonly id: string
  readonly group: number
  readonly lot: number
  readonly ties: Ties
}

const idsIn = (arrangement: Arrangement): ReadonlyArray<string> =>
  Array.flatten(Array.flatten(Array.flatten(arrangement)))

const tie = (ties: Map<string, Set<string>>, id: string, other: string): void => {
  ties.set(id, (ties.get(id) ?? new Set()).add(other))
}

// What is before what in a scope. A link that runs back in these lots closes a
// loop, and is the other way round.
const tiesIn = (scope: Scope, links: ReadonlyArray<Wire>, lots: ReadonlyArray<Arrangement>): Ties => {
  const ids = new Map([
    ...Array.map(scope.nodes, (node) => [node, node.id] as const),
    ...Array.flatMap(scope.groups, (group) => Array.map(nodesIn(group), (node) => [node, partIdOf(group)] as const))
  ])
  const order = new Map(
    Array.map(
      Array.flatMap(lots, (lot) => idsIn(lot)),
      (id, index) => [id, index] as const
    )
  )
  const [before, after] = [new Map<string, Set<string>>(), new Map<string, Set<string>>()]
  for (const link of links) {
    const [from, to] = [ids.get(link.from) ?? "", ids.get(link.to) ?? ""]
    const [start, end] = [order.get(from), order.get(to)]
    if (start !== undefined && end !== undefined && start !== end) {
      const [first, last] = start < end ? [from, to] : [to, from]
      tie(before, last, first)
      tie(after, first, last)
    }
  }
  return { before, after }
}

/** All that can be moved in a workflow that is drawn like this. What is in which lot, and before what, stays so. */
export const movablesIn = (
  scopes: ReadonlyArray<Scope>,
  links: ReadonlyArray<Wire>,
  { arrangements }: Drawing
): ReadonlyArray<Movable> =>
  Array.flatMap(scopes, (scope) => {
    const lots = arrangements.get(scope.index) ?? []
    const ties = tiesIn(scope, links, lots)
    return Array.flatMap(lots, (own, lot) => Array.map(idsIn(own), (id) => ({ id, group: scope.index, lot, ties })))
  })

/** What can be changed, how much worse a drawing may be at first and at last, and how many to make. */
export interface Changes {
  readonly movables: ReadonlyArray<Movable>
  /** The shapes that each group can have, by its index. */
  readonly shapes: ReadonlyArray<readonly [group: number, shapes: ReadonlyArray<Shape>]>
  readonly rows: { readonly least: number; readonly most: number }
  readonly heat: { readonly first: number; readonly last: number }
  readonly tries: number
  readonly random: Random
}

// How many of a hundred changes give a group another shape, cut rows elsewhere,
// and stack one part with another. The rest put one elsewhere.
const shares = { shape: 8, rows: 5, joined: 30 }

const pick = <A>(all: ReadonlyArray<A>, random: Random): A | undefined => at(all, random(all.length))

const changed = (forms: Drawing["arrangements"], { movables, random, rows, shapes }: Changes): Forms | undefined => {
  const kind = random(100)
  if (kind < shares.shape && shapes.length > 0) {
    const [group, own] = pick(shapes, random) ?? [0, []]
    const shape = pick(own, random)
    return shape === undefined ? undefined : new Map<number, Shape | Arrangements>(forms).set(group, shape)
  }
  const movable = pick(movables, random)
  const lots = forms.get(movable?.group ?? 0) ?? []
  const lot = lots[movable?.lot ?? 0]
  if (movable === undefined || lot === undefined) {
    return undefined
  }
  const move = { ...movable, random }
  const next =
    kind < shares.shape + shares.rows
      ? recut(lot, random)
      : kind < shares.shape + shares.rows + shares.joined
        ? joined(lot, move)
        : elsewhere(lot, move)
  const isAllowed =
    next !== undefined &&
    (next.length === lot.length || (next.length >= rows.least && next.length <= rows.most)) &&
    !Equal.equals(next, lot)
  return isAllowed
    ? new Map([...forms, [movable.group, Array.map(lots, (each) => (each === lot ? next : each))]])
    : undefined
}

/** The best drawing on the way. `weigh` draws a workflow in these forms, unless that costs `most` or more. */
export const annealed = <A extends Weighed>(
  start: A,
  weigh: (forms: Forms, most: number) => A | undefined,
  changes: Changes
): A => {
  const { heat, random, tries } = changes
  let [now, best] = [start, start]
  let made = 0
  // One that can't be made costs next to nothing, but in some workflows few can.
  for (let asked = 0; made < tries && asked < tries * 10; asked += 1) {
    const forms = changed(now.drawing.arrangements, changes)
    if (forms !== undefined) {
      const worse = heat.first * (heat.last / heat.first) ** (made / tries)
      const next = weigh(forms, now.cost - worse * Math.log((random(1000) + 1) / 1001))
      made += 1
      now = next ?? now
      best = now.cost < best.cost ? now : best
    }
  }
  return best
}

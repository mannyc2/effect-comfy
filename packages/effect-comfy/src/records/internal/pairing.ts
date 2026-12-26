/**
 * Which node of another run each node of a run is.
 *
 * This depends on no setting, only on the nodes and how they are linked.
 */
import { Array, Option, Order, Record } from "effect"
import type { Facts, Node } from "./facts.ts"
import { stuffOf } from "./inputs.ts"
import type { Place, Shape } from "./shapes.ts"

/** How the nodes of two runs go together. */
export interface Pairs {
  readonly own: Shape
  readonly other: Shape
  /** By index, the other's node that each of the run's own is, and the other way round. None for one that only one has. */
  readonly twins: ReadonlyArray<Place | undefined>
  readonly back: ReadonlyArray<Place | undefined>
  /** The ids of the nodes that only the run itself has, and of those that only the other has. */
  readonly mine: ReadonlySet<string>
  readonly theirs: ReadonlySet<string>
}

type Found = Array<Place | undefined>

interface Pairing {
  readonly own: Shape
  readonly other: Shape
  readonly twins: Found
  readonly back: Found
}

const put = ({ back, twins }: Pairing, mine: Place, their: Place) => {
  twins[mine.index] = their
  back[their.index] = mine
}

const isFree = ({ back, twins }: Pairing, mine: Place, their: Place): boolean =>
  twins[mine.index] === undefined && back[their.index] === undefined

// Whether a node has another in its place, by the ids: the same input reads from both, or both read all the same.
const isInPlaceOf = ({ other, own }: Pairing, mine: Place, their: Place): boolean => {
  const theirReaders = other.readers.get(their.id) ?? []
  const isReadThere = Array.some(own.readers.get(mine.id) ?? [], ({ id, input }) =>
    Array.some(theirReaders, (each) => each.id === id && each.input === input)
  )
  const readsAlike =
    mine.links.size === their.links.size &&
    Array.every(Array.fromIterable(mine.links), ([input, [source]]) => their.links.get(input)?.[0] === source)
  return isReadThere || (mine.links.size > 0 && readsAlike)
}

/**
 * Whether an id is that of one node in one of the workflows, and of another in the
 * other. Then all of them were given anew, and say nothing. Not so when someone
 * only gave a node another class.
 */
const isNumberedAnew = (pairing: Pairing): boolean => {
  const { other, own } = pairing
  return Array.some(own.places, (mine) => {
    const their = other.byId.get(mine.id)
    // Where a result is saved can well change places with another.
    const isMoved = their?.whole !== mine.whole && other.alike.has(mine.whole) && own.readers.has(mine.id)
    return their !== undefined && (their.classType === mine.classType ? isMoved : !isInPlaceOf(pairing, mine, their))
  })
}

const pairById = (pairing: Pairing) => {
  for (const mine of pairing.own.places) {
    const same = pairing.other.byId.get(mine.id)
    if (same?.classType === mine.classType) {
      put(pairing, mine, same)
    }
  }
}

// The nodes that have all the same above and below them. Of several, those with one id go together.
const pairAlike = (pairing: Pairing) => {
  const { other, own } = pairing
  for (const mine of own.places) {
    const same = other.byId.get(mine.id)
    if (same?.whole === mine.whole && isFree(pairing, mine, same)) {
      put(pairing, mine, same)
    }
  }
  for (const mine of own.places) {
    const same = Array.findFirst(other.alike.get(mine.whole) ?? [], (each) => isFree(pairing, mine, each))
    if (Option.isSome(same)) {
      put(pairing, mine, same.value)
    }
  }
}

// Whether two nodes are one, as far as it is known: 2 when they are a pair, 1 when they can become one.
const agree = (pairing: Pairing, mine: Place | undefined, their: Place | undefined): 0 | 1 | 2 =>
  mine === undefined || their === undefined
    ? 0
    : pairing.twins[mine.index] === their
      ? 2
      : mine.classType === their.classType && isFree(pairing, mine, their)
        ? 1
        : 0

/** Two nodes of one class that are in no pair yet, and how much the ones around them agree. */
interface Candidate {
  readonly mine: Place
  readonly their: Place
  /** Whether one is read where the other is, but for nodes that were put in between or swapped. */
  isBehind: boolean
  likeness: number
}

/**
 * How much speaks for two nodes being the same: first what they read from, then
 * what reads from them. So of two samplers in a row, the first is the one that a
 * workflow with a single one has.
 */
const likenessOf = (pairing: Pairing, { isBehind, mine, their }: Candidate): number => {
  const { other, own } = pairing
  let sources = 0
  for (const [input, [source, slot]] of mine.links) {
    const link = their.links.get(input)
    sources += link?.[1] === slot ? agree(pairing, own.byId.get(source), other.byId.get(link[0])) : 0
  }
  const theirReaders = other.readers.get(their.id) ?? []
  let readers = isBehind ? 1 : 0
  for (const { id, input, slot } of own.readers.get(mine.id) ?? []) {
    let most = 0
    for (const each of theirReaders) {
      if (each.input === input && each.slot === slot) {
        most = Math.max(most, agree(pairing, own.byId.get(id), other.byId.get(each.id)))
      }
    }
    readers += most
  }
  const isSameAround = mine.above === their.above || mine.below === their.below
  return sources + readers === 0 ? 0 : sources * 1e6 + readers * 10 + (isSameAround ? 1 : 0)
}

/**
 * The next node of a class that an input gets something from, past those that were
 * put in between: behind a LoRA, the checkpoint. Only through what is in no pair,
 * and by inputs for the same thing.
 */
const behind = (
  { byId }: Shape,
  found: Found,
  { from, input }: { readonly from: Place; readonly input: string },
  classType: string
): Place | undefined => {
  const seen = new Set([from])
  // It grows while it is gone through, so the nearest come first.
  for (const { links } of seen) {
    const alike = Array.filter(Array.fromIterable(links), ([name]) => stuffOf(name) === stuffOf(input))
    const inOrder = Array.sortWith(alike, ([name]) => (name === input ? 0 : 1), Order.Number)
    for (const [, [source]] of inOrder) {
      const next = byId.get(source)
      if (next !== undefined && found[next.index] === undefined && !seen.has(next)) {
        if (next.classType === classType) {
          return next
        }
        seen.add(next)
      }
    }
  }
  return undefined
}

const free = (found: Found, { places }: Shape): ReadonlyArray<Place> =>
  Array.sortWith(
    Array.filter(places, ({ index }) => found[index] === undefined),
    ({ rank }) => rank,
    Order.Number
  )

// The nodes that one reads from, and those that read from it.
const around = ({ byId, readers }: Shape, { id, links }: Place): ReadonlyArray<Place> => {
  const sources = Array.map(Array.fromIterable(links.values()), ([source]) => source)
  const others = Array.map(readers.get(id) ?? [], (reader) => reader.id)
  return Array.flatMap([...sources, ...others], (each) => Option.toArray(Option.fromUndefinedOr(byId.get(each))))
}

// The rest goes by what is around each, the clearest case first.
const pairByPlace = (pairing: Pairing) => {
  const { back, other, own, twins } = pairing
  const theirs = Array.groupBy(free(back, other), ({ classType }) => classType)
  const all = Array.flatMap(free(twins, own), (mine) =>
    Array.map(
      Option.getOrElse(Record.get(theirs, mine.classType), (): ReadonlyArray<Place> => []),
      (their): Candidate => ({ mine, their, isBehind: false, likeness: 0 })
    )
  )
  if (all.length === 0) {
    return
  }
  const of = new Map<Place, Array<Candidate>>()
  for (const each of all) {
    for (const place of [each.mine, each.their]) {
      const known = of.get(place) ?? []
      known.push(each)
      of.set(place, known)
    }
  }
  const rate = (each: Candidate) => {
    each.likeness = isFree(pairing, each.mine, each.their) ? likenessOf(pairing, each) : 0
  }
  const look = (places: ReadonlyArray<Place>) => {
    for (const place of places) {
      Array.forEach(of.get(place) ?? [], (each) => rate(each))
    }
  }
  const setBehind = (mine: Place | undefined, their: Place | undefined) => {
    for (const each of mine === undefined ? [] : (of.get(mine) ?? [])) {
      if (each.their === their) {
        each.isBehind = true
        rate(each)
      }
    }
  }
  // Where one of a pair reads from another node than the other, something was put in between. Or the
  // one is there instead of the other, and then what those read from is in the same place too.
  const lookBehind = (mine: Place, their: Place) => {
    const seen = new Set([mine])
    const open: Array<readonly [mine: Place, their: Place]> = [[mine, their]]
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      const [reader, theirReader] = at
      for (const [input, [source]] of reader.links) {
        const [from, twin] = [own.byId.get(source), other.byId.get(theirReader.links.get(input)?.[0] ?? "")]
        if (from === undefined || twin === undefined || !isFree(pairing, from, twin)) {
          continue
        }
        if (from.classType === twin.classType) {
          if (reader !== mine) {
            setBehind(from, twin)
          }
          continue
        }
        const next = behind(own, twins, { from, input }, twin.classType)
        const theirNext = behind(other, back, { from: twin, input }, from.classType)
        setBehind(next, twin)
        setBehind(from, theirNext)
        if (next === undefined && theirNext === undefined && !seen.has(from)) {
          seen.add(from)
          open.push([from, twin])
        }
      }
    }
  }
  for (const mine of own.places) {
    const their = twins[mine.index]
    if (their !== undefined) {
      lookBehind(mine, their)
    }
  }
  look(Array.fromIterable(of.keys()))
  for (;;) {
    let best: Candidate | undefined = undefined
    for (const each of all) {
      if (each.likeness > (best?.likeness ?? 0)) {
        best = each
      }
    }
    if (best === undefined) {
      return
    }
    put(pairing, best.mine, best.their)
    lookBehind(best.mine, best.their)
    look([best.mine, best.their, ...around(own, best.mine), ...around(other, best.their)])
  }
}

// The nodes in no pair that nothing reads from.
const endsOf = (found: Found, shape: Shape): ReadonlyArray<Place> =>
  Array.filter(free(found, shape), ({ id }) => !shape.readers.has(id))

// What a workflow gives is still that when something else was put in front of it.
const pairEnds = (pairing: Pairing) => {
  const { back, other, own, twins } = pairing
  const theirs = endsOf(back, other)
  for (const mine of endsOf(twins, own)) {
    const same = Array.findFirst(theirs, (each) => each.classType === mine.classType && isFree(pairing, mine, each))
    if (Option.isSome(same)) {
      put(pairing, mine, same.value)
    }
  }
}

const idsOf = (found: Found, { places }: Shape): ReadonlySet<string> =>
  new Set(Array.flatMap(places, ({ id, index }) => (found[index] === undefined ? [id] : [])))

const pair = (own: Shape, other: Shape): Option.Option<Pairs> => {
  const [mine, theirs] = [own.places.length, other.places.length]
  const fewest = (Math.max(mine, theirs) * 2) / 3
  if (mine === 0 || Math.min(mine, theirs) < fewest) {
    return Option.none()
  }
  const twins: Found = Array.makeBy(mine, () => undefined)
  const back: Found = Array.makeBy(theirs, () => undefined)
  const pairing: Pairing = { own, other, twins, back }
  if (!isNumberedAnew(pairing)) {
    pairById(pairing)
  }
  pairAlike(pairing)
  pairByPlace(pairing)
  pairEnds(pairing)
  const [onlyMine, onlyTheirs] = [idsOf(twins, own), idsOf(back, other)]
  return mine - onlyMine.size < fewest
    ? Option.none()
    : Option.some({ own, other, twins, back, mine: onlyMine, theirs: onlyTheirs })
}

/**
 * Finds which node of another run each of a run's is, when the two are of one
 * workflow: at least two thirds of the nodes of either are in both.
 *
 * A node is the same when it is in the same place. Whoever runs a workflow again
 * and again keeps its ids, and then those say it too.
 *
 * The runs of one workflow have a few arrangements of its nodes between them, so
 * it is worked out once for each of those. Ask for all that is held against one run
 * at once: what is known goes with the function.
 */
export const pairsFor = (own: Facts): ((other: Facts) => Option.Option<Pairs>) => {
  const known = new Map<Shape, Option.Option<Pairs>>()
  return ({ shape }) => {
    const pairs = known.get(shape) ?? pair(own.shape, shape)
    known.set(shape, pairs)
    return pairs
  }
}

const across = ({ byId }: Shape, found: ReadonlyArray<Place | undefined>, id: string): Place | undefined => {
  const place = byId.get(id)
  return place === undefined ? undefined : found[place.index]
}

/** The other's node that is one of the run's own, by the id it has there. None for one that only the run itself has. */
export const otherOf = ({ own, twins }: Pairs, id: string): Place | undefined => across(own, twins, id)

/** The run's own node that is one of the other's. */
export const ownOf = ({ back, other }: Pairs, id: string): Place | undefined => across(other, back, id)

/** The same as `otherOf`, with all that is known of the node. */
export const twinOf = (pairs: Pairs, other: Facts, id: string): Node | undefined => {
  const place = otherOf(pairs, id)
  return place === undefined ? undefined : other.nodes[place.index]
}

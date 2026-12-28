/**
 * Which node of another run each node of a run is.
 *
 * This depends on no setting, only on the nodes and how they are linked. Whoever runs a workflow again and again keeps
 * its ids, and then those say it. Otherwise it shows in what is around each node.
 */
import { Array, Function, Option, Order } from "effect"
import { type Facts, isCounted, isGood, type Node, type Runs } from "./facts.ts"
import { stuffOf } from "./inputs.ts"
import { type Form, type Link, type Place, readersIn, type Shape } from "./shapes.ts"

/** Where in the other's list each node of one workflow is, and the other way round. `undefined` for one that only one has. */
interface Match {
  readonly twins: ReadonlyArray<number | undefined>
  readonly back: ReadonlyArray<number | undefined>
}

/** How the nodes of two runs go together. */
export interface Pairs extends Match {
  readonly own: Shape
  readonly other: Shape
}

// Whether a node has another in its place, by the ids: the same input reads from both, or both read all the same.
const isInPlaceOf = (own: Shape, other: Shape, mine: Place, their: Place): boolean =>
  Array.some(own.readers.get(mine.id) ?? [], ({ id, input }) =>
    Array.some(other.readers.get(their.id) ?? [], (each) => each.id === id && each.input === input)
  ) ||
  (mine.links.size > 0 &&
    mine.links.size === their.links.size &&
    Array.every(Array.fromIterable(mine.links), ([input, [source]]) => their.links.get(input)?.[0] === source))

/**
 * Whether an id is that of one node in one of the workflows, and of another in the other. Then all of them were given
 * anew, and say nothing. Not so when someone only gave a node another class.
 */
const areNumberedAnew = (own: Shape, other: Shape): boolean =>
  Array.some(own.places, (mine) => {
    const their = other.byId.get(mine.id)
    return their === undefined
      ? false
      : their.classType !== mine.classType
        ? !isInPlaceOf(own, other, mine, their)
        : // Where a result is saved can well change places with another.
          their.whole !== mine.whole && other.alike.has(mine.whole) && own.readers.has(mine.id)
  })

/** A workflow as if it did without the nodes of a class that the other one has none of: behind a LoRA, the checkpoint. */
const pastOthers = ({ byId, places }: Shape, { places: others }: Shape) => {
  const classes = new Set(Array.map(others, ({ classType }) => classType))
  const pastThem = (input: string, link: Link): Link => {
    let at = link
    for (const _ of places) {
      const from = byId.get(at[0])
      const next = Array.findFirst(
        from === undefined || classes.has(from.classType) ? [] : from.links,
        ([name]) => stuffOf(name) === stuffOf(input)
      )
      if (Option.isNone(next)) {
        return at
      }
      at = next.value[1]
    }
    return at
  }
  const nodes = Array.map(places, (place) => ({
    ...place,
    links: new Map(Array.map(Array.fromIterable(place.links), ([input, link]) => [input, pastThem(input, link)]))
  }))
  return { byId: new Map(Array.map(nodes, (node) => [node.id, node])), readers: readersIn(nodes) }
}

const match = (own: Shape, other: Shape): Option.Option<Match> => {
  const fewest = (Math.max(own.places.length, other.places.length) * 2) / 3
  if (own.places.length === 0 || Math.min(own.places.length, other.places.length) < fewest) {
    return Option.none()
  }
  const [twins, back] = [new Map<string, Place>(), new Map<string, Place>()]
  const isFree = (mine: Place, their: Place): boolean => !twins.has(mine.id) && !back.has(their.id)
  const put = (mine: Place, their: Place | undefined) => {
    if (their !== undefined && isFree(mine, their)) {
      twins.set(mine.id, their)
      back.set(their.id, mine)
    }
  }
  const areAnew = areNumberedAnew(own, other)
  for (const mine of own.places) {
    const same = other.byId.get(mine.id)
    if (areAnew ? same?.whole === mine.whole : same?.classType === mine.classType) {
      put(mine, same)
    }
  }
  for (const mine of own.places) {
    const same = Array.findFirst(other.alike.get(mine.whole) ?? [], (each) => isFree(mine, each))
    put(mine, Option.getOrUndefined(same))
  }

  const [here, there] = [pastOthers(own, other), pastOthers(other, own)]
  // Whether two nodes are one, as far as it is known: 2 when they are a pair, 1 when they can become one.
  const agree = (id: string, theirId: string): number => {
    const [mine, their] = [own.byId.get(id), other.byId.get(theirId)]
    return mine === undefined || their === undefined
      ? 0
      : twins.get(id)?.id === theirId
        ? 2
        : mine.classType === their.classType && isFree(mine, their)
          ? 1
          : 0
  }
  /**
   * How much speaks for two nodes being the same: first what they read from, then what reads from them. So of two
   * samplers in a row, the first is the one that a workflow with a single one has.
   */
  const likenessOf = (mine: Place, their: Place): number => {
    let [sources, readers, inputs] = [0, 0, 0]
    for (const [input, [source, slot]] of here.byId.get(mine.id)?.links ?? []) {
      const link = there.byId.get(their.id)?.links.get(input)
      if (link?.[1] === slot) {
        sources += agree(source, link[0])
        inputs++
      }
    }
    const theirReaders = there.readers.get(their.id) ?? []
    for (const { id, input, slot } of here.readers.get(mine.id) ?? []) {
      const same = Array.filter(theirReaders, (each) => each.input === input && each.slot === slot)
      readers += Math.max(0, ...Array.map(same, (each) => agree(id, each.id)))
      inputs += Math.min(1, same.length)
    }
    const isSameAround = mine.above === their.above || mine.below === their.below
    // That they go by the same inputs only tells which of several it is.
    return sources + readers > 0 || (isSameAround && inputs > 0)
      ? sources * 1e6 + readers * 1e3 + (isSameAround ? 100 : 0) + inputs
      : 0
  }
  let open = Array.flatMap(own.places, (mine) =>
    Array.flatMap(other.places, (their) =>
      mine.classType === their.classType && isFree(mine, their) ? [[mine, their] as const] : []
    )
  )
  // The clearest case first, and of those that are as clear the first in the workflow.
  while (open.length > 0) {
    const [best] = Array.sortWith(open, ([mine, their]) => -likenessOf(mine, their), Order.Number)
    if (best === undefined || likenessOf(...best) === 0) {
      break
    }
    put(...best)
    open = Array.filter(open, ([mine, their]) => isFree(mine, their))
  }
  return twins.size < fewest
    ? Option.none()
    : Option.some({
        twins: Array.map(own.places, ({ id }) => twins.get(id)?.index),
        back: Array.map(other.places, ({ id }) => back.get(id)?.index)
      })
}

// Where in both workflows the ids are that they share.
const sharedIds = (own: Shape, other: Shape): string => {
  let text = ""
  for (const { id, index } of own.places) {
    const there = other.byId.get(id)?.index
    text += there === undefined ? "" : `${index} ${there},`
  }
  return text
}

const matchesOf = Function.memoize((_own: Form) =>
  Function.memoize((_other: Form) => new Map<string, Option.Option<Match>>())
)

// What goes together depends on nothing else than the forms and the ids that both have. With new ids in each run, each
// two runs have shapes of their own, but there are only a few forms.
const pairsOf = Function.memoize((own: Shape) =>
  Function.memoize((other: Shape): Option.Option<Pairs> => {
    const known = matchesOf(own.form)(other.form)
    const ids = sharedIds(own, other)
    const its = known.get(ids) ?? match(own, other)
    known.set(ids, its)
    return Option.map(its, ({ back, twins }) => ({ own, other, twins, back }))
  })
)

/** A run to hold another one against, and which node of it each of that one's is. */
export interface Other {
  readonly facts: Facts
  readonly pairs: Pairs
}

/**
 * The runs of the same workflow, the newest first, and one for each prompt: at least two thirds of the nodes of either
 * are in both. Of texts that were hidden with another key, one can't tell whether they are the same.
 *
 * The runs of one workflow have a few arrangements of its nodes between them, so what goes together is worked out once for
 * each two of those.
 */
export const pairedWith = ({ byId }: Runs, own: Facts, isMeant: (other: Facts) => boolean): ReadonlyArray<Other> =>
  Array.flatMap(Array.fromIterable(byId.values()), (facts) => {
    const isComparable =
      facts.sender !== own.sender && isCounted(facts) && facts.run.key === own.run.key && isMeant(facts)
    return Array.map(Option.toArray(isComparable ? pairsOf(own.shape)(facts.shape) : Option.none()), (pairs) => ({
      facts,
      pairs
    }))
  })

/** Those of them that worked. */
export const othersOf = (
  runs: Runs,
  own: Facts,
  isMeant: (other: Facts) => boolean = () => true
): ReadonlyArray<Other> => pairedWith(runs, own, (other) => isGood(other) && isMeant(other))

/** Whether two runs were on the same ComfyUI and GPU, as far as both tell. */
export const isSameMachine = (own: Facts, other: Facts): boolean =>
  other.machine !== undefined && other.machine === own.machine

const placeAt = ({ places }: Shape, index: number | undefined): Place | undefined =>
  index === undefined ? undefined : places[index]

/** The other's node that is one of the run's own, by the id it has there. None for one that only the run itself has. */
export const otherOf = ({ other, own, twins }: Pairs, id: string): Place | undefined =>
  placeAt(other, twins[own.byId.get(id)?.index ?? -1])

/** The run's own node that is one of the other's. */
export const ownOf = ({ back, other, own }: Pairs, id: string): Place | undefined =>
  placeAt(own, back[other.byId.get(id)?.index ?? -1])

/** The same as `otherOf`, with all that is known of the node. */
export const twinOf = (pairs: Pairs, other: Facts, id: string): Node | undefined =>
  other.byId.get(otherOf(pairs, id)?.id ?? "")

const without = ({ places }: Shape, found: ReadonlyArray<number | undefined>): ReadonlySet<string> =>
  new Set(Array.flatMap(places, ({ id, index }) => (found[index] === undefined ? [id] : [])))

/** The ids of the nodes that only the run itself has. */
export const mineIn = ({ own, twins }: Pairs): ReadonlySet<string> => without(own, twins)

/** The ids of those that only the other has. */
export const theirsIn = ({ back, other }: Pairs): ReadonlySet<string> => without(other, back)

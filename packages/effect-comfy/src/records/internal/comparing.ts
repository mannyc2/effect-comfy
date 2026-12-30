/**
 * What differs between two recorded runs, and what would make the one like the
 * other.
 *
 * Runs whose texts were hidden with different keys are not to be compared here:
 * their marks say nothing about each other.
 */
import { Array, Equal, Number, Option, Order, Predicate, Record, String } from "effect"
import { isLink } from "../../internal/apiGraph.ts"
import type { Difference, InputDifference, NodeRef, NodeWithHelpers, Patch } from "../RunHistory.ts"
import { isHidden, modelsOf, type Problem } from "../RunRecord.ts"
import { isLoraRow } from "./hiding.ts"
import { type Facts, goesRound, type Node, runningWith, type Spot } from "./facts.ts"
import { type Group, rewiredOf, type Side } from "./groups.ts"
import { isApplied, isSwitchedOff, type Kind, ratioOf } from "./inputs.ts"
import { mineIn, ownOf, type Pairs, theirsIn, twinOf } from "./pairing.ts"
import { isNumber, type Json, textOf, valueText } from "./values.ts"

const isSame = (one: Json | undefined, two: Json | undefined): boolean => one === two || Equal.equals(one, two)

// The seeds of the nodes that have no other in their place.
const seedsOf = ({ seeds }: Facts, only: ReadonlySet<string>): ReadonlyArray<string> =>
  Array.sort(
    Array.flatMap(Array.fromIterable(only), (id) =>
      Array.map(Array.fromIterable(seeds.get(id)?.values() ?? []), (seed) => textOf(seed))
    ),
    Order.String
  )

/** Whether two runs began with the same noise. */
export const isSameSeed = (own: Facts, other: Facts, pairs: Pairs): boolean => {
  for (const [id, seeds] of own.seeds) {
    const twin = twinOf(pairs, other, id)
    for (const [input, seed] of twin === undefined ? [] : seeds) {
      if (twin !== undefined && !isSame(seed, other.seeds.get(twin.id)?.get(input))) {
        return false
      }
    }
  }
  const [mine, theirs] = [seedsOf(own, mineIn(pairs)), seedsOf(other, theirsIn(pairs))]
  // One sampler in the place of another drew this one's noise, or some of its own.
  return mine.length === 0 || theirs.length === 0 || Equal.equals(mine, theirs)
}

// -----------------------------------------------------------------------------
// What differs
// -----------------------------------------------------------------------------

/** A difference, and what is known of it. */
export interface Found {
  readonly difference: Difference
  readonly runs: Readonly<Record<Side, Facts>>
  /** The nodes that have it, as each of the runs has them. Those that only one of them has are with their helpers. */
  readonly nodes: Readonly<Record<Side, ReadonlyArray<Node>>>
  /** What it can do. `missing` are nodes that only the other run has. */
  readonly kind: Kind | "missing" | "nodes"
  /**
   * Of an amount or a portion: how many times as much the run asks for by this, and by all of those
   * that differ in the node. `NaN` for anything else, and when it is not known.
   */
  readonly ratio: number
  readonly nodeRatio: number
  /** The run's own nodes that it is about: those that have it, and those that read from the ones that differ. */
  readonly about: ReadonlyArray<string>
  /** Of nodes that only one of the runs has, whether what the other has in their place goes through them. */
  readonly isBetween: boolean
}

type Inputs = Array.NonEmptyReadonlyArray<InputDifference>

interface Changed extends Pick<Found, "nodeRatio" | "ratio"> {
  readonly node: Node
  /** The one that it is held against. */
  readonly twin: Node
  readonly inputs: Inputs
  readonly kind: Kind
}

const isSize = (input: string): boolean => input === "width" || input === "height"
const isMuch = (kind: Kind): boolean => kind === "amount" || kind === "portion"

// The strongest first: a size that is also told to the model is a size.
const powers: ReadonlyArray<Kind> = [
  "amount",
  "portion",
  "model",
  "other",
  "lora",
  "strength",
  "steps",
  "sampler",
  "guidance"
]

const changeText = ({ inputs }: Changed): string => {
  let text = ""
  for (const { input, other, own } of inputs) {
    text += `${input} ${valueText(own)} ${valueText(other)}\n`
  }
  return text
}

// The same change in several nodes is one decision of whoever made it.
const together = (changes: ReadonlyArray<Changed>, runs: Found["runs"]): ReadonlyArray<Found> =>
  Array.map(
    changes.length > 1
      ? Record.values(Array.groupBy(changes, (each) => changeText(each)))
      : Array.map(changes, (each) => Array.of(each)),
    (same): Found => {
      const strongest = Option.flatMap(
        Array.findFirst(powers, (kind) => Array.some(same, (each) => each.kind === kind)),
        (kind) => Array.findFirst(same, (each) => each.kind === kind)
      )
      const { inputs, kind, nodeRatio, ratio } = Option.getOrElse(strongest, () => same[0])
      return {
        difference: {
          _tag: "Inputs",
          nodes: Array.map(same, ({ node: { classType, id } }) => ({ node: id, classType })),
          inputs
        },
        runs,
        nodes: { own: Array.map(same, ({ node }) => node), other: Array.map(same, ({ twin }) => twin) },
        kind,
        ratio,
        nodeRatio,
        about: Array.map(same, ({ node }) => node.id),
        isBetween: false
      }
    }
  )

type Row = readonly [name: string, value: Json | undefined]

const rowsOf = ({ inputs }: Node): ReadonlyArray<Row> =>
  Array.filter(Array.fromIterable(inputs), ([, value]) => isLoraRow(value))

const fileOf = (value: Json | undefined): string | null => (isLoraRow(value) ? value.lora : null)

// Which row of two lists is the same one, the surest first.
const sameRow: ReadonlyArray<(mine: Row, theirs: Row) => boolean> = [
  (mine, theirs) => fileOf(mine[1]) === fileOf(theirs[1]),
  (mine, theirs) => mine[0] === theirs[0],
  () => true
]

/**
 * A node of the other run with the rows of its LoRA list named as in the run's own. Such a list names them anew once its
 * workflow was loaded again, so that `lora_2` can be what `lora_1` was before.
 */
const withRowsLike = (own: Node, twin: Node): Node => {
  const rows = rowsOf(twin)
  if (Array.every(rows, ([name, value]) => isSame(own.inputs.get(name), value))) {
    return twin
  }
  const names = new Map<string, string>()
  let open = rowsOf(own)
  for (const isIt of sameRow) {
    for (const row of rows) {
      const mine = names.has(row[0]) ? Option.none() : Array.findFirst(open, (each) => isIt(each, row))
      if (Option.isSome(mine)) {
        names.set(row[0], mine.value[0])
        open = Array.filter(open, (each) => each !== mine.value)
      }
    }
  }
  // One that the run has no row for keeps its name, or gets one that is free.
  for (const [name] of rows) {
    if (!names.has(name)) {
      const isFree = (each: string): boolean => !own.inputs.has(each) && !Array.contains(names.values(), each)
      const others = Array.makeBy(own.inputs.size + rows.length, (at) => String.replace(name, /\d+$/, `${at + 1}`))
      names.set(
        name,
        Option.getOrElse(
          Array.findFirst([name, ...others], (each) => isFree(each)),
          () => name
        )
      )
    }
  }
  const renamed = <A>(each: ReadonlyMap<string, A>): ReadonlyMap<string, A> =>
    new Map(Array.map(Array.fromIterable(each), ([name, value]) => [names.get(name) ?? name, value]))
  return { ...twin, inputs: renamed(twin.inputs), kinds: renamed(twin.kinds) }
}

// Doing without a LoRA only looks different.
const withoutLora: Kind = "look"

// What an input can do that one of the runs gave a model file, and the other maybe something else.
const strongerOf = (one: Kind | undefined, two: Kind | undefined): Kind =>
  one === "lora" || two === "lora" ? "lora" : one === "model" || two === "model" ? "model" : (one ?? two ?? "other")

/** Some nodes, and those that are there for them. */
export const withTheirHelpers = (nodes: ReadonlyArray<NodeWithHelpers>): ReadonlyArray<NodeRef> =>
  Array.flatMap(nodes, ({ classType, helpers, node }) => [{ node, classType }, ...helpers])

/** A node with its model, if it is a LoRA or a ControlNet: only the file tells one of these from another. */
const withModel = ({ run: { workflow = {} } }: Facts, node: NodeWithHelpers): NodeWithHelpers => {
  const ids = Array.map(withTheirHelpers([node]), (each) => each.node)
  const [model, ...others] = /lora|^ControlNetApply/i.test(node.classType)
    ? modelsOf({ workflow: Record.filter(workflow, (_, id) => Array.contains(ids, id)) })
    : []
  return model === undefined || others.length > 0 ? node : { ...node, model }
}

const nodesOf = ({ byId }: Facts, nodes: ReadonlyArray<NodeWithHelpers>): ReadonlyArray<Node> =>
  Array.flatMap(withTheirHelpers(nodes), ({ node }) => Option.toArray(Option.fromUndefinedOr(byId.get(node))))

const areLoras = (nodes: ReadonlyArray<Node>): boolean =>
  Array.every(nodes, ({ kinds }) => Array.contains(kinds.values(), "lora"))

/** What of two runs to look at. */
export interface Asked {
  /** The nodes to look at, of the run's own. All of them when left out. */
  readonly among?: ReadonlySet<string> | undefined
  /** The nodes for which it counts what their files are called. */
  readonly namesOf?: ReadonlySet<string> | undefined
}

/**
 * What a run has set differently from another. A link in it has the ids of the
 * run itself on both sides.
 */
export const differencesOf = (
  own: Facts,
  other: Facts,
  pairs: Pairs,
  { among, namesOf }: Asked = {}
): ReadonlyArray<Found> => {
  const runs = { own, other }
  const { groups, readers, swaps } = rewiredOf(pairs)
  const isAsked = (id: string): boolean => among === undefined || among.has(id)

  // What the other gave an input, in the ids of the run itself.
  const theirsOf = (twin: Node | undefined, input: string): Json | undefined => {
    const link = twin?.links.get(input)
    return link === undefined ? twin?.inputs.get(input) : [ownOf(pairs, link[0])?.id ?? link[0], link[1]]
  }

  const changes = Array.empty<Changed>()
  const compare = (node: Node, their: Node, isMeant: (input: string) => boolean = () => true) => {
    const { id, inputs, kinds } = node
    const twin = withRowsLike(node, their)
    const fed = readers.get(id)
    const given = (input: string): InputDifference => ({
      input,
      own: inputs.get(input),
      other: fed === undefined ? twin.inputs.get(input) : theirsOf(twin, input)
    })
    const changed = Array.empty<InputDifference>()
    const look = (input: string) => {
      const each = given(input)
      // What the other had switched off says nothing.
      const isTold = fed?.has(input) !== true && !isSwitchedOff(twin.inputs, input)
      if (!isSame(each.own, each.other) && isTold && isMeant(input)) {
        changed.push(each)
      }
    }
    for (const [input, value] of inputs) {
      if (fed !== undefined || value !== twin.inputs.get(input)) {
        look(input)
      }
    }
    for (const input of twin.inputs.keys()) {
      if (!inputs.has(input)) {
        look(input)
      }
    }
    // A width goes with its height, also when only one of them changed.
    const isPair = inputs.has("width") && inputs.has("height")
    const sizes = isPair && Array.some(changed, ({ input }) => isSize(input))
    const decisions: ReadonlyArray<Inputs> = [
      ...(sizes ? [[given("width"), given("height")] as const] : []),
      ...Array.flatMap(changed, (each): ReadonlyArray<Inputs> => (isPair && isSize(each.input) ? [] : [[each]]))
    ]
    const read = Array.map(decisions, (each) => {
      const [{ input, own: value }] = each
      const stronger = strongerOf(kinds.get(input), twin.kinds.get(input))
      const kind = stronger === "lora" && !isApplied(value) ? withoutLora : stronger
      return { inputs: each, kind, ratio: isMuch(kind) ? ratioOf(each) : globalThis.Number.NaN }
    })
    const [first, ...others] = Array.filter(read, ({ kind }) => isMuch(kind))
    const nodeRatio =
      first === undefined
        ? globalThis.Number.NaN
        : others.length === 0
          ? first.ratio
          : ratioOf(Array.flatMap([first, ...others], (each) => each.inputs))
    for (const each of read) {
      if (each.kind !== "name" || namesOf?.has(id) === true) {
        changes.push({ ...each, node, twin, nodeRatio })
      }
    }
  }
  Array.forEach(own.nodes, (node) => {
    const twin = twinOf(pairs, other, node.id)
    if (twin !== undefined && (twin !== node || readers.has(node.id)) && isAsked(node.id)) {
      compare(node, twin)
    }
  })
  // A node that is there instead of another can have been given another size as well. What else the two
  // were given need not mean the same.
  for (const [id, otherId] of swaps) {
    const [node, instead] = [own.byId.get(id), other.byId.get(otherId)]
    if (node !== undefined && instead !== undefined && isAsked(id)) {
      compare(node, instead, (input) => isNumber(node.inputs.get(input)) && isNumber(instead.inputs.get(input)))
    }
  }

  const foundOf = (group: Group, about: ReadonlyArray<string>): Found => {
    const isMissing = group.own.length === 0
    const nodes = { own: nodesOf(own, group.own), other: nodesOf(other, group.other) }
    const isOfLoras = areLoras(nodes.own) && areLoras(nodes.other)
    return {
      difference: {
        _tag: "Nodes",
        own: Array.map(group.own, (each) => withModel(own, each)),
        other: Array.map(group.other, (each) => withModel(other, each)),
        readers: Array.map(Record.values(Array.groupBy(group.readers, ({ node }) => node)), (same) => ({
          node: same[0].node,
          classType: same[0].classType,
          inputs: Array.map(same, ({ input, like, node }) => ({
            input,
            own: own.byId.get(node)?.inputs.get(input),
            other: theirsOf(twinOf(pairs, other, like.node), like.input)
          }))
        }))
      },
      runs,
      nodes,
      kind: isOfLoras ? (isMissing ? withoutLora : "lora") : isMissing ? "missing" : "nodes",
      ratio: globalThis.Number.NaN,
      nodeRatio: globalThis.Number.NaN,
      about,
      isBetween: group.isBetween
    }
  }
  return [
    ...together(changes, runs),
    ...Array.flatMap(groups, (group) => {
      const about = Array.map([...withTheirHelpers(group.own), ...group.readers], ({ node }) => node)
      return Array.some(about, (id) => isAsked(id)) ? [foundOf(group, about)] : []
    })
  ]
}

/**
 * Whether the rest of the workflow has to do with a difference. Nodes that nothing
 * else reads from only add a result of their own.
 */
export const isRead = ({ difference }: Found): boolean =>
  Predicate.isTagged(difference, "Inputs") || difference.readers.length > 0

/** The classes of the nodes that only one of the runs has. None when a difference is about something else. */
export const classesOf = ({ difference }: Found): ReadonlyArray<string> =>
  Predicate.isTagged(difference, "Nodes")
    ? Array.map(withTheirHelpers([...difference.own, ...difference.other]), ({ classType }) => classType)
    : []

/** Whether a difference is in what ComfyUI named: in that input, or in the whole node when it named none. */
export const touches = (difference: Difference, { input, node }: Problem): boolean => {
  const isInput = (each: { readonly input: string }): boolean => input === undefined || each.input === input
  return Predicate.isTagged(difference, "Inputs")
    ? Array.some(difference.nodes, (each) => each.node === node) &&
        Array.some(difference.inputs, (each) => isInput(each))
    : Array.some(withTheirHelpers(difference.own), (each) => each.node === node) ||
        Array.some(difference.readers, (each) => each.node === node && Array.some(each.inputs, (one) => isInput(one)))
}

/** Which setting a difference is in, whatever the other run had there. */
export const settingOf = ({ difference }: Found): string =>
  Array.join(
    Predicate.isTagged(difference, "Inputs")
      ? [...Array.map(difference.inputs, ({ input }) => input), ...Array.map(difference.nodes, ({ node }) => node)]
      : difference.own.length > 0
        ? Array.map(difference.own, ({ node }) => node)
        : Array.map(difference.other, ({ classType }) => classType),
    "\n"
  )

// How far apart two values are, from 0 to 1. Two that are no numbers are as far apart as can be.
const apart = ({ other, own }: InputDifference): number =>
  isNumber(own) && isNumber(other) && own > 0 && other > 0 ? Math.min(1, Math.abs(Math.log(own / other))) : 1

/** How much would have to change in a run to be like the other. */
export const distanceOf = (found: ReadonlyArray<Found>): number =>
  Number.sumAll(
    Array.map(found, ({ difference }) =>
      Predicate.isTagged(difference, "Nodes") ? 1 : Number.sumAll(Array.map(difference.inputs, (each) => apart(each)))
    )
  )

// -----------------------------------------------------------------------------
// Making one like the other
// -----------------------------------------------------------------------------

type Nodes = Extract<Difference, { readonly _tag: "Nodes" }>

// Whether a patch keeps just these from running, and leaves the rest a workflow that ComfyUI takes.
const takesOut = (own: Facts, patch: Patch, nodes: ReadonlyArray<Nodes>): boolean => {
  const [before, after] = [runningWith(own, {}), runningWith(own, patch)]
  const told = new Set(
    Array.flatMap(nodes, (difference) => Array.map(withTheirHelpers(difference.own), ({ node }) => node))
  )
  return (
    !Array.some(nodes, ({ own: mine }) => Array.some(mine, ({ node }) => after.has(node))) &&
    Array.every(Array.fromIterable(before), (id) => after.has(id) || told.has(id)) &&
    !goesRound(own, patch)
  )
}

// The inputs that have their value from the same node as this one.
const besides = ({ holders }: Facts, node: string, input: string): ReadonlyArray<Spot> =>
  Array.flatMap(Array.fromIterable(holders.values()), ({ feeds }) =>
    Array.some(feeds, (each) => each.node === node && each.input === input) ? feeds : []
  )

// What the other run gave an input. A row of a LoRA list that it did without can be switched off.
const givenBy = ({ other, own }: InputDifference): Json | undefined =>
  other === undefined && isLoraRow(own) ? { ...own, on: false } : other

/**
 * The patch that makes a run's workflow like the other's in these respects. None
 * when there is no such patch, or when it is not known: a patch can't add a node
 * or take an input away, and what a record hides is not known. Nor can it keep a
 * node from running that another one shows the result of. And none when it would
 * keep more of them from running than differ, or have them read from each other in a
 * circle, as when two nodes changed places and only one of them is to move.
 */
export const patchOf = (own: Facts, found: ReadonlyArray<Found>): Option.Option<Patch> => {
  const changed = Array.flatMap(found, ({ difference }) =>
    Predicate.isTagged(difference, "Nodes")
      ? Array.map(difference.readers, ({ inputs, node }) => ({ node, inputs }))
      : Array.map(difference.nodes, ({ node }) => ({
          node,
          inputs: Array.map(difference.inputs, (each) => ({ ...each, other: givenBy(each) }))
        }))
  )
  // What one node gives its value to stays the same, also after the node that failed.
  const along = Array.flatMap(changed, ({ inputs, node }) =>
    Array.flatMap(inputs, (each) =>
      isLink(each.other)
        ? []
        : Array.map(besides(own, node, each.input), (spot) => ({
            node: spot.node,
            inputs: [{ ...each, input: spot.input }]
          }))
    )
  )
  const set = [...along, ...changed]
  const isKnown = Array.every(
    set,
    ({ inputs, node }) =>
      !isHidden(node) &&
      Array.every(
        inputs,
        ({ input, other }) =>
          other !== undefined && !isHidden(input) && !isHidden(other) && !(isLink(other) && isHidden(other[0]))
      )
  )
  const patch: Patch = Record.map(
    Array.groupBy(set, ({ node }) => node),
    (same) => ({
      inputs: Record.fromEntries(
        Array.flatMap(same, ({ inputs }) => Array.map(inputs, ({ input, other }) => [input, other ?? null] as const))
      )
    })
  )
  const nodes = Array.flatMap(found, ({ difference }) => (Predicate.isTagged(difference, "Nodes") ? [difference] : []))
  const isRewiring =
    nodes.length > 0 ||
    Array.some(set, ({ inputs }) => Array.some(inputs, (each) => isLink(each.own) || isLink(each.other)))
  return isKnown && !Array.some(nodes, ({ other }) => other.length > 0) && (!isRewiring || takesOut(own, patch, nodes))
    ? Option.some(patch)
    : Option.none()
}

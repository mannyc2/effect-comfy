/** The inputs of a subgraph's node, and what each shows of the nodes inside. */
import { Array, Option, Predicate, Record, Result, String, Struct } from "effect"
import * as NodeSpec from "../../NodeSpec.ts"
import { drawnAs, hasNoSocket } from "./drawnWidgets.ts"
import { type InputSlot, type Node, type Subgraph, type SubgraphSlot } from "./model.ts"
import {
  classOf,
  isLinked,
  isUnfolding,
  leaves,
  type NodeWidget,
  type Read,
  type Reading,
  readOn,
  shownWidgets,
  withoutGone
} from "./nodeWidgets.ts"
import { isUnder, joined, linkedTo, linkInto, socketsFor, widgetOf, withOriginSlot, withTargetSlot } from "./opening.ts"
import { type SavedGraph, savedLink, SUBGRAPH_INPUT } from "./savedGraph.ts"
import { entriesOf, leftBehind, placeInputs, Saved, widgetsOf } from "./widgetLayout.ts"

// Each subgraph after those that it has nodes of, in the order that the editor
// opens them. Those that are in themselves come last.
export const innermostFirst = (subgraphs: ReadonlyArray<Subgraph>): ReadonlyArray<Subgraph> => {
  const users = new Map(Array.map(subgraphs, ({ id }) => [id, new Set<Subgraph>()] as const))
  for (const subgraph of subgraphs) {
    for (const { type } of subgraph.nodes) {
      users.get(type)?.add(subgraph)
    }
  }
  const waiting = new Map<Subgraph, number>()
  for (const user of Array.flatMap(Array.fromIterable(users.values()), (each) => Array.fromIterable(each))) {
    waiting.set(user, (waiting.get(user) ?? 0) + 1)
  }
  const opened = Array.filter(subgraphs, (subgraph) => !waiting.has(subgraph))
  // It gets longer as it is read.
  for (const { id } of opened) {
    for (const user of users.get(id) ?? []) {
      const left = (waiting.get(user) ?? 0) - 1
      waiting.set(user, left)
      if (left === 0) {
        opened.push(user)
      }
    }
  }
  return [...opened, ...Array.filter(subgraphs, (subgraph) => (waiting.get(subgraph) ?? 0) > 0)]
}

// A widget of a node in a subgraph, beside its input `slot`. That of a nested
// subgraph's node has the name of the input that shows it.
export interface InnerWidget {
  readonly node: string
  readonly slot: number
  readonly widget: string
}

// A DynamicCombo of a node in a subgraph, or a list that grows, which an input of
// the subgraph feeds: the subgraph's node has what comes with it in the place of
// that node (`bindPromotedDynamicInput`). `slot` is it as the subgraph's node has
// it, by the name of the subgraph's input, and `holds` what the node in there
// holds for it and for what comes with it, by the names on the subgraph's node.
interface Unfolding {
  readonly slot: NodeSpec.InputSlot
  readonly holds: Readonly<Record<string, unknown>>
}

// An input of a subgraph, with the widget it shows and what it unfolds: those of
// the first node which it feeds to have either there.
export interface OpenInput {
  readonly slot: SubgraphSlot
  readonly shows: Option.Option<InnerWidget>
  readonly unfolds: Option.Option<Unfolding>
}

// A subgraph as far as it is opened.
export interface Opening {
  readonly subgraph: Subgraph
  readonly inputs: ReadonlyArray<OpenInput>
}

export type Openings = ReadonlyMap<string, Opening>

// What unfolds on a node while it has these values: its inputs, each choice's
// followed by those of the option it holds, and the values of their widgets. The
// editor gives the node the option of the one in the subgraph, with the values
// there, before it reads the node's own.
const unfold = ({ holds, slot }: Unfolding, values: Readonly<Record<string, unknown>> = {}): Read => {
  const before = Record.get(holds, slot.name)
  const isOther = Option.exists(Record.get(values, slot.name), (value) => !Option.contains(before, value))
  const saved = Saved.ByName({ values: isOther ? values : { ...holds, ...values } })
  const { inputs, widgets: placed } = placeInputs((each) => drawnAs(each), [slot], saved, 0, "InOption")
  const [left, own] = Array.partition([...placed, ...leftBehind((each) => drawnAs(each), slot, before)], (widget) =>
    widget.made === "Built" ? Result.succeed(widget) : Result.fail(widget)
  )
  const widgets = [...left, ...own]
  return { saved, layout: { inputs, widgets, entries: Array.flatMap(widgets, (widget) => entriesOf(widget)) } }
}

const heldIn = ({ layout, saved }: Read): Readonly<Record<string, unknown>> =>
  Record.fromEntries(Array.map(Array.getSomes(widgetsOf(layout, saved)), ([{ name }, value]) => [name, value] as const))

// What the input `name` of a node in a subgraph unfolds on the subgraph's node,
// as `called` there.
const unfoldingAt = (
  reading: Reading,
  open: Openings,
  node: Node,
  name: string,
  called: string
): Option.Option<Unfolding> => {
  const nested = open.get(node.type)
  const reads =
    nested !== undefined
      ? Array.map(Array.getSomes(Array.map(nested.inputs, ({ unfolds }) => unfolds)), (each) =>
          unfold(each, node.widgets_values_named)
        )
      : Option.exists(classOf(node, reading), ({ inputs }) =>
            Array.some(inputs, (slot) => isUnfolding(slot.spec) && (slot.name === name || isUnder(name, slot.name)))
          )
        ? Array.fromOption(readOn(node, reading))
        : []
  return Option.firstSomeOf(
    Array.map(reads, (read) =>
      Option.map(
        Array.findFirst(read.layout.inputs, (slot) => slot.name === name && leaves(node, slot)),
        ({ required, spec }) => ({
          slot: { name: called, required, forceInput: false, spec },
          holds: Record.fromEntries(
            Array.filterMap(Record.toEntries(heldIn(read)), ([widget, value]) =>
              widget === name || isUnder(widget, name)
                ? Result.succeed([`${called}${String.slice(widget, name.length)}`, value] as const)
                : Result.failVoid
            )
          )
        })
      )
    )
  )
}

export const openInputs = (
  reading: Reading,
  open: Openings,
  { inputs = [], links = [], nodes }: Subgraph
): ReadonlyArray<OpenInput> => {
  const byId = new Map(Array.map(nodes, (node) => [`${node.id}`, node] as const))
  const found = new Map<number, Pick<OpenInput, "shows" | "unfolds">>()
  for (const link of links) {
    const [, { origin, originSlot, target, targetSlot }] = savedLink(link)
    const node = origin === SUBGRAPH_INPUT && !found.has(originSlot) ? byId.get(target) : undefined
    const input = Option.flatMap(Option.fromUndefinedOr(node), (each) => Array.get(each.inputs ?? [], targetSlot))
    const slot = Array.get(inputs, originSlot)
    if (node !== undefined && Option.isSome(input) && Option.isSome(slot)) {
      const shows = Option.map(widgetOf(input.value), (widget) => ({ node: target, slot: targetSlot, widget }))
      const unfolds = unfoldingAt(reading, open, node, input.value.name, slot.value.name)
      if (Option.isSome(shows) || Option.isSome(unfolds)) {
        found.set(originSlot, { shows, unfolds })
      }
    }
  }
  return Array.map(inputs, (slot, index) => ({
    slot,
    ...(found.get(index) ?? { shows: Option.none(), unfolds: Option.none() })
  }))
}

// A graph whose subgraph nodes have the inputs that their subgraphs have by now.
// One that shows a widget says so.
export const withSockets = (open: Openings, { links = [], nodes }: SavedGraph) =>
  joined(
    Array.map(nodes, (node): Node => {
      const inputs = open.get(node.type)?.inputs
      if (inputs === undefined) {
        return node
      }
      const sockets = socketsFor(
        Array.map(inputs, ({ slot }) => slot),
        node.inputs ?? []
      )
      return {
        ...node,
        inputs: [
          ...Array.zipWith(sockets, inputs, ({ widget: _, ...socket }, { shows, slot: { name } }): InputSlot =>
            Option.isSome(shows) ? { ...socket, widget: { name } } : socket
          ),
          ...Array.drop(sockets, inputs.length)
        ]
      }
    }),
    links,
    ({ type }) => open.has(type)
  )

// An input of an option or a list, as the editor makes it.
const newSocket = (slot: NodeSpec.InputSlot): InputSlot => ({
  localized_name: slot.display?.label ?? slot.name,
  name: slot.name,
  type: NodeSpec.socketType(slot),
  ...(slot.required ? {} : { shape: 7 }),
  ...(Option.isSome(drawnAs(slot)) ? { widget: { name: slot.name } } : {}),
  link: null
})

// The items that the editor gives a list: up to those that were saved, with one
// after the last that is linked, and one more than it asks for at the least.
const itemsIn = (
  list: NodeSpec.InputSlot,
  least: number,
  saved: ReadonlyArray<InputSlot>
): ReadonlyArray<NodeSpec.InputSlot> => {
  const all = NodeSpec.expandedInputs(list, undefined)
  const places = new Map(Array.map(all, ({ name }, index) => [name, index] as const))
  const last = Array.reduce(saved, least, (most, input) =>
    Math.max(most, (places.get(input.name) ?? -1) + (isLinked(input) ? 1 : 0))
  )
  return Array.take(all, last + 1)
}

// What a subgraph's node has of its own for something that unfolds on it: its
// inputs, those it saved among them, and the values of their widgets.
const unfoldedOn = (node: Node, unfolding: Unfolding) => {
  const { name } = unfolding.slot
  const read = unfold(unfolding, node.widgets_values_named)
  if (leaves(node, unfolding.slot)) {
    return { inputs: [], values: Record.filter(heldIn(read), (_, widget) => widget === name) }
  }
  const saved = Array.filter(node.inputs ?? [], (input) => isUnder(input.name, name))
  const slots = Array.flatMap(read.layout.inputs, (slot) => [
    ...(slot.name === name || hasNoSocket(drawnAs(slot)) ? [] : [slot]),
    ...(NodeSpec.InputSpec.guards.Autogrow(slot.spec) ? itemsIn(slot, slot.spec.min, saved) : [])
  ])
  return {
    inputs: Array.map(slots, (slot) => {
      const made = newSocket(slot)
      return Option.match(
        Array.findFirst(saved, (input) => input.name === slot.name),
        {
          onNone: () => made,
          onSome: ({ widget: _, ...input }): InputSlot => ({ ...input, ...Struct.pick(made, ["widget"]) })
        }
      )
    }),
    values: heldIn(read)
  }
}

// The widgets of something that unfolds on a subgraph's node.
export const unfoldedWidgets = (node: Node, unfolding: Unfolding): ReadonlyArray<NodeWidget> =>
  shownWidgets(node, unfold(unfolding, node.widgets_values_named))

// A subgraph's node with what unfolds on it after the subgraph's inputs, and
// nothing of an option that it does not hold.
const withUnfolded = (open: Openings, node: Node): Node => {
  const shared = open.get(node.type)?.inputs ?? []
  const unfoldings = Array.getSomes(Array.map(shared, ({ unfolds }) => unfolds))
  if (!Array.isReadonlyArrayNonEmpty(unfoldings)) {
    return node
  }
  const names = new Set(Array.map(shared, ({ slot }) => slot.name))
  const isKept = (name: string) => names.has(name) || !Array.some(unfoldings, ({ slot }) => isUnder(name, slot.name))
  const own = Array.map(unfoldings, (unfolding) => unfoldedOn(node, unfolding))
  const [first, others] = Array.splitAt(node.inputs ?? [], shared.length)
  return {
    ...node,
    inputs: [
      ...first,
      ...Array.flatMap(own, ({ inputs }) => inputs),
      ...Array.filter(others, ({ name }) => isKept(name))
    ],
    widgets_values_named: {
      ...Record.filter(node.widgets_values_named ?? {}, (_, name) => isKept(name)),
      ...Record.fromEntries(Array.flatMap(own, ({ values }) => Record.toEntries(values)))
    }
  }
}

// Where each link ends that an input names, by `linkInto`.
const endsIn = (nodes: ReadonlyArray<Node>): ReadonlyMap<string, number> =>
  new Map(
    Array.flatMap(nodes, ({ id, inputs = [] }) =>
      Array.filterMap(inputs, ({ link }, slot) =>
        Predicate.isNotNullish(link) ? Result.succeed([linkInto(id, link), slot] as const) : Result.failVoid
      )
    )
  )

// A graph as the editor has it once these subgraphs are open. A link goes with
// the input that named it.
export const entered = (reading: Reading, open: Openings, graph: SavedGraph) => {
  const { links, nodes: placed } = withSockets(open, graph)
  const nodes = Array.map(placed, (node) => withUnfolded(open, withoutGone(reading, node)))
  const [before, after] = [endsIn(placed), endsIn(nodes)]
  return {
    nodes,
    links: Array.filterMap(links, (link) => {
      const [id, { target, targetSlot }] = savedLink(link)
      const end = linkInto(target, id)
      const slot = after.get(end)
      return slot === undefined && before.has(end)
        ? Result.failVoid
        : Result.succeed(slot === undefined || slot === targetSlot ? link : withTargetSlot(link, slot))
    })
  }
}

export const reopened = (reading: Reading, open: Openings, saved: Subgraph): Opening => {
  const subgraph = linkedTo(saved, entered(reading, open, saved))
  return { subgraph, inputs: openInputs(reading, open, subgraph) }
}

// The editor puts the inputs that show a widget after those that show none.
export const inOrder = ({ inputs, subgraph }: Opening): Opening => {
  const order = Array.flatten(
    Array.partition(inputs, (input, was) =>
      Option.isNone(input.shows) ? Result.succeed([was, input] as const) : Result.fail([was, input] as const)
    )
  )
  const now = new Map(Array.map(order, ([was], slot) => [was, slot] as const))
  return {
    inputs: Array.map(order, ([, input]) => input),
    subgraph: {
      ...subgraph,
      inputs: Array.map(order, ([, { slot }]) => slot),
      links: Array.map(subgraph.links ?? [], (link) => {
        const [, { origin, originSlot }] = savedLink(link)
        return origin === SUBGRAPH_INPUT ? withOriginSlot(link, now.get(originSlot) ?? originSlot) : link
      })
    }
  }
}

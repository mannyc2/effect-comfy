/** The widgets that an older editor listed on a subgraph's node, as inputs of the subgraph. */
import { Array, HashMap, Option, Predicate, Record, Result, Schema } from "effect"
import * as NodeSpec from "../../NodeSpec.ts"
import { type InputSlot, type Link, type Node, Rest, type Subgraph, type SubgraphSlot } from "./model.ts"
import { numbering, positional, type Reading, widgetsOn } from "./nodeWidgets.ts"
import { decodeKeyed, widgetOf } from "./opening.ts"
import { isAny, linksById, savedLink, SUBGRAPH_INPUT, SUBGRAPH_OUTPUT, typeName } from "./savedGraph.ts"
import { type InnerWidget, inOrder, type Opening, type Openings, type OpenInput, reopened } from "./subgraphInputs.ts"
import { isList } from "./virtualNodes.ts"

// A widget that an older editor lists on a subgraph's node (`proxyWidgets`): the
// id of a node in the subgraph, the name of its widget and, for a nested
// subgraph's node, the id of the node in there that has it. The id is "-1" for
// the widget of the subgraph's own input of that name.
const ProxyWidget = Schema.Tuple([Schema.String, Schema.String, Schema.optionalKey(Schema.String)])

type ProxyWidget = typeof ProxyWidget.Type

// A list that the editor keeps in a node's properties, as it is or as JSON.
const ProxyWidgets = Schema.Array(ProxyWidget)

const SetAside = Schema.Array(
  Schema.StructWithRest(Schema.Struct({ originalEntry: ProxyWidget, hostValue: Schema.optional(Schema.Unknown) }), Rest)
)

const decodeProxies = Schema.decodeUnknownOption(Schema.Union([ProxyWidgets, Schema.fromJsonString(ProxyWidgets)]))

export const decodeSetAside = Schema.decodeUnknownOption(Schema.Union([SetAside, Schema.fromJsonString(SetAside)]))

export const encodeSetAside = Schema.encodeOption(Schema.fromJsonString(SetAside))

export const quarantine = "proxyWidgetErrorQuarantine"

export const propertiesOf = (node: Node): Readonly<Record<string, unknown>> =>
  Option.getOrElse(decodeKeyed(node["properties"]), () => ({}))

// Whether the names that a subgraph's node saved count, rather than the places
// of its values.
export const readsNames = (
  inputs: ReadonlyArray<OpenInput>,
  { widgets_values: placed, widgets_values_named: named }: Node,
  restoreNamed: boolean
): boolean =>
  named !== undefined &&
  (restoreNamed || placed === undefined || Array.some(inputs, (input) => Option.isSome(input.unfolds)))

// The values that a subgraph's node saved, by the names of its inputs: as it
// has them, or else those of `widgets_values`, one for each input that shows a
// widget. An editor that unfolds an option on the node saves more, and the names
// too. A value which the editor had no place for once, and set aside with the
// name of an input, comes before those.
export const valuesOf = (
  inputs: ReadonlyArray<OpenInput>,
  node: Node,
  restoreNamed: boolean
): Readonly<Record<string, unknown>> => {
  const { widgets_values: placed, widgets_values_named: named } = node
  if (named !== undefined && readsNames(inputs, node, restoreNamed)) {
    return named
  }
  const showing = Array.filter(inputs, ({ shows }) => Option.isSome(shows))
  const setAside = Array.filterMap(
    Option.getOrElse(decodeSetAside(propertiesOf(node)[quarantine]), () => []),
    ({ hostValue, originalEntry: [id, name] }) =>
      id === "-1" && hostValue !== undefined ? Result.succeed([name, hostValue] as const) : Result.failVoid
  )
  return Result.match(positional(placed), {
    onFailure: (keyed) => keyed,
    onSuccess: (values) => ({
      ...Record.fromEntries(
        Array.zip(
          Array.map(showing, ({ slot }) => slot.name),
          values
        )
      ),
      // The first of an input counts.
      ...Record.fromEntries(Array.reverse(setAside))
    })
  })
}

// An entry of the list on a subgraph's node, and the value saved in its place.
interface Listed {
  readonly entry: ProxyWidget
  readonly value: Option.Option<unknown>
  readonly index: number
}

export const listedOn = (node: Node): ReadonlyArray<Listed> => {
  const values = isList(node.widgets_values) ? node.widgets_values : []
  return Array.map(
    Option.getOrElse(decodeProxies(propertiesOf(node)["proxyWidgets"]), () => []),
    (entry, index) => ({ entry, value: Array.get(values, index), index })
  )
}

const prefixed = /^(?:\s*\d+\s*:)*\s*(\d+)\s*:\s*(.+)$/

// The ways to read an entry's name, of which the first that fits counts. Before
// entries had a third element, the name had the id of the node further in that
// has the widget in front of it ("41: seed"), after those of any around that.
const spellings = ([, name, within]: ProxyWidget): Array.NonEmptyReadonlyArray<
  readonly [name: string, within: string | undefined]
> => {
  const [, node, own] = prefixed.exec(name) ?? []
  return own === undefined
    ? [[name, within]]
    : [
        [name, within],
        [own, node]
      ]
}

// An input of a node in a subgraph.
type End = readonly [node: Node, slot: number]

// A subgraph that gets more inputs. `socketsIn` has the inputs of a node in it,
// as they are by now. `feed` adds an input to the subgraph, from which these
// inputs of its nodes get their values in place of what fed them, and gives the
// name it has.
const growing = (subgraph: Subgraph) => {
  const { inputs = [], links = [], nodes } = subgraph
  const free = numbering(
    "_",
    Array.map(inputs, ({ name }) => name)
  )
  const highest = Array.reduce(links, 0, (most, link) => Math.max(most, savedLink(link)[0]))
  const addedInputs: Array<SubgraphSlot> = []
  const addedLinks: Array<Link> = []
  const changed = new Map<string, Array<InputSlot>>()
  const socketsIn = (node: Node): Array<InputSlot> => {
    const sockets = changed.get(`${node.id}`) ?? [...(node.inputs ?? [])]
    changed.set(`${node.id}`, sockets)
    return sockets
  }
  return {
    socketsIn,
    feed: ({ name, ...slot }: SubgraphSlot, into: ReadonlyArray<End>): string => {
      const called = free(name)
      for (const [node, target] of into) {
        const id = highest + addedLinks.length + 1
        addedLinks.push({
          id,
          type: slot.type,
          origin_id: SUBGRAPH_INPUT,
          origin_slot: inputs.length + addedInputs.length,
          target_id: node.id,
          target_slot: target
        })
        const sockets = socketsIn(node)
        const socket = sockets[target]
        if (socket !== undefined) {
          sockets[target] = { ...socket, link: id }
        }
      }
      addedInputs.push({ ...slot, name: called })
      return called
    },
    grown: (): Subgraph => ({
      ...subgraph,
      inputs: [...inputs, ...addedInputs],
      links: [...links, ...addedLinks],
      nodes: Array.map(nodes, (node): Node => {
        const sockets = changed.get(`${node.id}`)
        return sockets === undefined ? node : { ...node, inputs: sockets }
      })
    })
  }
}

// The property of a PrimitiveNode with the name of the input that the editor
// has put in its place, for the subgraph's other nodes that list its widget.
const bypassedTo = "proxyBypassedToSubgraphInput"

type Slots = ReadonlyMap<string, NodeSpec.InputSlot>

// The inputs that the widgets of a node set, by their names, when its class is known.
const slotsOn = (node: Node, reading: Reading): Option.Option<Slots> =>
  Option.map(
    widgetsOn(node, reading),
    (widgets) =>
      new Map(
        Array.flatMap(widgets, ({ input, name }) => Array.map(Array.fromOption(input), (slot) => [name, slot] as const))
      )
  )

// What the widgets that one input of a subgraph sets must have alike (`SubgraphInput.matchesWidget`): their kind, and
// a number's limits, which are these when its class says none.
const likenessOf = ({ display, spec }: NodeSpec.InputSlot) => {
  const { guards } = NodeSpec.InputSpec
  const { _tag: kind } = spec
  const isInt = guards.Int(spec)
  return isInt || guards.Float(spec)
    ? [display?.widget, spec.min ?? 0, spec.max ?? 2048, spec.step ?? (isInt ? 1 : 0.5)]
    : [kind, guards.String(spec) && spec.multiline]
}

/**
 * A subgraph with inputs for the widgets that an older editor listed on one of
 * its nodes, and the values of that node for its inputs, by their names
 * (`given`, and in `places` where each is in its list), as the editor opens them (`flushProxyWidgetMigration`,
 * ComfyUI_frontend 1.61.13). All nodes of the subgraph have the new inputs.
 *
 * - A widget that an input shows already only gives that input its value.
 * - Any other gets an input at the end, which feeds it in place of what did.
 * - A PrimitiveNode's comes after all those, and gets one input for all the
 *   widgets that the node still feeds, when they are alike (`likenessOf`). When
 *   they are not, the node goes on feeding them its own value.
 * - One that is not there, or that no link can feed, is left out, and so is a
 *   PrimitiveNode's that feeds an output of the subgraph too.
 *
 */
export const adopt = (
  reading: Reading,
  open: Openings,
  saved: Subgraph,
  listed: ReadonlyArray<Listed>
): { readonly opening: Opening; readonly given: Readonly<Record<string, unknown>>; readonly places: Places } => {
  const { inputs, subgraph } = reopened(reading, open, saved)
  const { feed, grown, socketsIn } = growing(subgraph)
  const byId = new Map(Array.map(subgraph.nodes, (node) => [`${node.id}`, node] as const))
  const names = new Set(Array.map(inputs, ({ slot }) => slot.name))
  // The first input to show a widget is the last that is set.
  const shownBy = HashMap.fromIterable(
    Array.flatMap(Array.reverse(inputs), ({ shows, slot }) =>
      Array.map(Array.fromOption(shows), ({ node, widget }) => [[node, widget] as const, slot.name] as const)
    )
  )
  const known = new Map<Node, Option.Option<Slots>>()
  const slotsOf = (node: Node) => {
    const slots = known.get(node) ?? slotsOn(node, reading)
    known.set(node, slots)
    return slots
  }
  const given = new Map<string, unknown>()
  const places = new Map<string, number>()
  const give = (input: string, { index, value }: Listed) => {
    if (Option.isSome(value)) {
      given.set(input, value.value)
      places.set(input, index)
    }
  }

  // Which input of a node is for its widget `name`. A node that saved none for
  // it gets one, when its class has the widget.
  const slotOf = (node: Node, name: string, within: string | undefined): Option.Option<number> => {
    const nested = open.get(node.type)
    if (nested !== undefined) {
      const showing = (isIt: (input: OpenInput, shown: InnerWidget) => boolean) =>
        Array.findFirstIndex(nested.inputs, (input) => Option.exists(input.shows, (shown) => isIt(input, shown)))
      return Option.orElse(
        showing(({ slot }, shown) =>
          within === undefined
            ? slot.name === name || shown.widget === name
            : shown.node === within && shown.widget === name
        ),
        () => showing(({ slot }) => slot.name === name)
      )
    }
    const sockets = socketsIn(node)
    const own = Array.findFirstIndex(sockets, (input) => Option.contains(widgetOf(input), name))
    return Option.match(slotsOf(node), {
      onNone: () => own,
      onSome: (each) =>
        Option.map(Option.fromUndefinedOr(each.get(name)), (slot) =>
          Option.getOrElse(
            own,
            () => sockets.push({ name, type: NodeSpec.socketType(slot), widget: { name }, link: null }) - 1
          )
        )
    })
  }

  const primitives = new Map<Node, Array<Listed>>()
  for (const each of listed) {
    const { entry } = each
    const [id, name] = entry
    const node = byId.get(id)
    const isPrimitive = node?.type === "PrimitiveNode"
    const shown = id === "-1" ? name : isPrimitive ? propertiesOf(node)[bypassedTo] : undefined
    if (Predicate.isString(shown) && names.has(shown)) {
      give(shown, each)
    } else if (isPrimitive) {
      primitives.set(node, [...(primitives.get(node) ?? []), each])
    } else if (node !== undefined) {
      const found = Array.findFirst(spellings(entry), ([spelled, within]) =>
        Option.map(slotOf(node, spelled, within), (slot) => [spelled, slot] as const)
      )
      if (Option.isSome(found)) {
        const [spelled, slot] = found.value
        const socket = Option.getOrUndefined(Array.get(socketsIn(node), slot))
        const input = Option.getOrElse(HashMap.get(shownBy, [id, spelled] as const), () =>
          feed(
            {
              name: spelled,
              type: socket?.type,
              ...Record.getSomes({ label: Option.fromUndefinedOr(socket?.["label"]) })
            },
            [[node, slot]]
          )
        )
        give(input, each)
      }
    }
  }

  const links = linksById(subgraph.links)
  const inPlaceOf = new Map<string, string>()
  for (const [node, entries] of primitives) {
    const [output] = node.outputs ?? []
    const ends = Array.getSomes(
      Array.map(output?.links ?? [], (id) =>
        Option.map(Option.fromUndefinedOr(links.get(id)), (link) => ({ ...link, id }))
      )
    )
    const into = Array.filterMap(ends, ({ id, target, targetSlot }) => {
      const inner = byId.get(target)
      return inner !== undefined && Option.exists(Array.get(socketsIn(inner), targetSlot), ({ link }) => link === id)
        ? Result.succeed([inner, targetSlot] as const)
        : Result.failVoid
    })
    const feedsOutput = Array.some(ends, ({ target }) => target === SUBGRAPH_OUTPUT)
    const type = typeName(output?.type)
    const fed = Array.getSomes(
      Array.map(into, ([target, slot]) =>
        Option.map(Array.get(socketsIn(target), slot), (input) => ({ input, target }))
      )
    )
    const alike = Array.dedupe(
      Array.getSomes(
        Array.map(fed, ({ input, target }) =>
          Option.gen(function* () {
            const slot = (yield* slotsOf(target)).get(yield* widgetOf(input))
            return likenessOf(yield* Option.fromUndefinedOr(slot))
          })
        )
      )
    )
    const fitsAll =
      alike.length < 2 &&
      Array.every(fed, ({ input }) => {
        const own = typeName(input.type)
        return own === type || isAny(own) || isAny(type)
      })
    const [name, ...others] = new Set(Array.map(entries, ({ entry }) => Array.lastNonEmpty(spellings(entry))[0]))
    if (name !== undefined && others.length === 0 && Array.isReadonlyArrayNonEmpty(into) && fitsAll && !feedsOutput) {
      // One that saved no title has that of the class, which was once "PrimitiveNode".
      const title = node.title === undefined || node.title === "" ? "Primitive" : node.title
      const input = feed({ name: title === "PrimitiveNode" ? name : title, type: output?.type ?? "*" }, into)
      Option.map(
        Array.findFirst(entries, ({ value }) => Option.isSome(value)),
        (first) => give(input, first)
      )
      inPlaceOf.set(`${node.id}`, input)
    }
  }

  const after = grown()
  const nodes = Array.map(after.nodes, (node): Node => {
    const input = inPlaceOf.get(`${node.id}`)
    return input === undefined ? node : { ...node, properties: { ...propertiesOf(node), [bypassedTo]: input } }
  })
  return { opening: inOrder(reopened(reading, open, { ...after, nodes })), given: Record.fromEntries(given), places }
}

// Where a subgraph's node has the values for its inputs in `widgets_values`.
export type Places = ReadonlyMap<string, number>

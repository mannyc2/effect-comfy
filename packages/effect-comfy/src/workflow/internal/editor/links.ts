/** What feeds an input: past muted and bypassed nodes, subgraphs and the editor's own nodes. */
import { Array, Data, Graph, HashSet, Option, Record, Result, String } from "effect"
import * as NodeSpec from "../../NodeSpec.ts"
import { drawnIn, hasNoSocket, valueOf } from "./drawnWidgets.ts"
import { type Flat, type Held, type Promoted, type Siblings, Vertex, type Wire } from "./flatGraph.ts"
import { type Node } from "./model.ts"
import { classOf, type Reading, readOn, widgetValues } from "./nodeWidgets.ts"
import { isUnder } from "./opening.ts"
import { BYPASSED, fits, isAny, MUTED, typeName } from "./savedGraph.ts"
import { Resolution, restoredByName } from "./virtualNodes.ts"

// Where an input's value comes from: an output, a value an editor-only node
// gives the widget it feeds, a subgraph instance's widget value, nothing, or
// a link that cannot be followed.
export type Source = Data.TaggedEnum<{
  Output: { readonly node: string; readonly slot: number }
  Value: { readonly found: Held }
  Promoted: { readonly found: Held }
  Nothing: {}
  Failed: { readonly reason: string }
}>

export const Source = Data.taggedEnum<Source>()

export const noSource: Source = Source.Nothing()

export interface Conversion extends Reading {
  readonly graph: Flat
  // The edge into each input of each vertex (`feedsOf`).
  readonly feeds: ReadonlyMap<Graph.NodeIndex, ReadonlyMap<number, Graph.Edge<Wire>>>
}

// The edge into each input of each vertex, by vertex and input: the first of
// the graph's edges into it, read once rather than for each input.
export const feedsOf = (graph: Flat): Conversion["feeds"] => {
  const feeds = new Map<Graph.NodeIndex, Map<number, Graph.Edge<Wire>>>()
  for (const edge of Graph.values(Graph.edges(graph))) {
    const into = feeds.get(edge.target) ?? new Map<number, Graph.Edge<Wire>>()
    if (!into.has(edge.data.targetSlot)) {
      into.set(edge.data.targetSlot, edge)
    }
    feeds.set(edge.target, into)
  }
  return feeds
}

type Followed = HashSet.HashSet<readonly [vertex: Graph.NodeIndex, slot: number]>

// A socket of a node that is open in the editor, and its place among the inputs
// that the file has, or none when the file leaves it out.
interface OpenSocket {
  readonly name: string
  readonly type: string
  readonly saved: Option.Option<number>
}

// The sockets of a node, in the editor's order. An export leaves out those of
// the widgets that nothing is linked to, so the file alone does not say. The
// editor makes a node with every socket of its class, in the class's order, and
// lays the saved ones over them by name; a list has a socket of its own before
// those it grows. What the class does not tell of comes last (`addInputs` and
// `configure` in litegraphService.ts, ComfyUI_frontend 1.61.13; 1.59.6 made the
// sockets without a widget first).
const openSockets = (node: Node, reading: Reading): ReadonlyArray<OpenSocket> => {
  const inFile = Array.map(node.inputs ?? [], ({ name, type }, index): OpenSocket => ({
    name,
    type: typeName(type),
    saved: Option.some(index)
  }))
  const made = Option.match(classOf(node, reading), {
    onNone: () => [],
    onSome: (spec) => {
      const drawn = drawnIn(spec)
      const inputs = Option.match(readOn(node, reading), {
        onNone: () => spec.inputs,
        onSome: ({ layout }) => layout.inputs
      })
      return Array.flatMap(inputs, (slot): ReadonlyArray<OpenSocket> => {
        if (hasNoSocket(drawn(slot))) {
          return []
        }
        const type = NodeSpec.socketType(slot)
        // One of several types is as narrow in the file as what is linked beside it.
        const isOpen = isAny(type) || String.includes(type, ",")
        const own = Option.match(
          Array.findFirst(inFile, ({ name }) => name === slot.name),
          {
            onNone: () => ({ name: slot.name, type, saved: Option.none() }),
            onSome: (saved) => (isOpen ? saved : { ...saved, type })
          }
        )
        const grown = NodeSpec.InputSpec.isAnyOf(["Autogrow", "Dynamic"])(slot.spec)
          ? Array.filter(inFile, ({ name }) => isUnder(name, slot.name))
          : []
        return [own, ...grown]
      })
    }
  })
  const names = new Set(Array.map(made, ({ name }) => name))
  return [...made, ...Array.filter(inFile, ({ name }) => !names.has(name))]
}

// The socket of a bypassed node that stands in for its output `slot`, read by
// an input of type `type` (`_getBypassSlotIndex` in ExecutableNodeDTO.ts).
const bypassSocket = (
  node: Node,
  sockets: ReadonlyArray<OpenSocket>,
  slot: number,
  type: string
): Option.Option<OpenSocket> => {
  const beside = Array.get(sockets, slot)
  if (isAny(type)) {
    return Option.orElse(beside, () => Array.head(sockets))
  }
  const output = typeName(Option.getOrUndefined(Option.map(Array.get(node.outputs ?? [], slot), (each) => each.type)))
  const fitsBoth = (socket: OpenSocket) => fits(socket.type, output) && fits(socket.type, type)
  return Option.filter(beside, (socket) => fitsBoth(socket)).pipe(
    Option.orElse(() => Array.findFirst(sockets, (socket) => socket.type === type)),
    Option.orElse(() => Array.findFirst(sockets, (socket) => fitsBoth(socket)))
  )
}

// Whether an input of the subgraph around feeds input `slot` of `vertex`.
export const isFromSubgraph = ({ feeds, graph }: Conversion, vertex: Graph.NodeIndex, slot: number): boolean =>
  Option.exists(
    Option.flatMap(Option.fromUndefinedOr(feeds.get(vertex)?.get(slot)), ({ source }) => Graph.getNode(graph, source)),
    (from) => Vertex.$is("SubgraphInputs")(from)
  )

// The type that input `slot` of `vertex` looks for behind its link: its `own`, or
// what the input of the subgraph around looks for when it reads that one.
export const soughtType = (conversion: Conversion, vertex: Graph.NodeIndex, slot: number, own: string): string =>
  Option.match(
    Option.flatMap(Option.fromUndefinedOr(conversion.feeds.get(vertex)?.get(slot)), ({ data, source }) =>
      Option.flatMap(Graph.getNode(conversion.graph, source), (from) =>
        Vertex.$is("SubgraphInputs")(from)
          ? Option.map(Array.get(from.types, data.originSlot), (type) => ({ source, at: data.originSlot, type }))
          : Option.none()
      )
    ),
    {
      onNone: () => own,
      onSome: ({ at, source, type }) => soughtType(conversion, source, at, type)
    }
  )

// What feeds input `slot` of `vertex`, for an input of type `type`. `seen`
// holds the outputs already followed: meeting one again means the links loop.
export const feeding = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  slot: number,
  type: string,
  seen: Followed
): Source =>
  Option.match(Option.fromUndefinedOr(conversion.feeds.get(vertex)?.get(slot)), {
    onNone: () => noSource,
    onSome: (edge) => following(conversion, edge.source, edge.data.originSlot, type, seen)
  })

// What output `slot` of `vertex` gives an input of type `type`.
const following = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  slot: number,
  type: string,
  seen: Followed
): Source => {
  const output = [vertex, slot] as const
  if (HashSet.has(seen, output)) {
    return Source.Failed({ reason: "its links form a loop" })
  }
  const next = HashSet.add(seen, output)
  return Option.match(Graph.getNode(conversion.graph, vertex), {
    onNone: () => noSource,
    onSome: (found) =>
      Vertex.$match(found, {
        SubgraphOutputs: () => feeding(conversion, vertex, slot, type, next),
        SubgraphInputs: ({ promoted }) => {
          const fed = feeding(conversion, vertex, slot, type, next)
          return Source.$is("Nothing")(fed)
            ? Option.match(
                Option.flatMap(Option.flatten(Array.get(promoted, slot)), (widget) =>
                  promotedValue(conversion, widget)
                ),
                {
                  onNone: () => fed,
                  onSome: (shown) => Source.Promoted({ found: shown })
                }
              )
            : fed
        },
        Node: (node) => followingNode(conversion, node, output, type, next)
      })
  })
}

// A subgraph instance's widget value: the one it saved, or else the value of
// the inner widget it shows, which that widget's node saved or defaults to.
const promotedValue = (conversion: Conversion, { from, saved }: Promoted): Option.Option<Held> =>
  Option.orElse(saved, () =>
    Option.flatMap(Record.get(conversion.specs, from.node.type), (spec) =>
      Option.flatMap(
        Result.getSuccess(widgetValues(from.node, `${from.node.id}`, spec, conversion.restoreNamed)),
        (widgets) =>
          Option.map(valueOf(widgets, from.widget), (value): Held => ({
            node: `${from.node.id}`,
            widget: from.widget,
            value
          }))
      )
    )
  )

// What an editor-only node calls its first widget, when it saved names.
const firstWidget = ({ widgets_values_named: named }: Node): string =>
  Option.getOrElse(Array.head(Record.keys(named ?? {})), () => "value")

// Whether the editor reads `node` as if it were active, whatever its mode: a
// PrimitiveNode has put its value into the widgets it is linked to before the
// editor reads any link (`applyToGraph`, ComfyUI_frontend 1.59.6), and
// KJNodes' GetNode reports a bypassed one as active while the editor queues
// (`get mode` in its setgetnodes.js), since it has no input to pass on.
const readsAsActive = (node: Node): boolean =>
  node.type === "PrimitiveNode" || (node.type === "GetNode" && node.mode === BYPASSED)

const followingNode = (
  conversion: Conversion,
  { id, node, siblings }: Data.TaggedEnum.Value<Vertex, "Node">,
  [vertex, slot]: readonly [vertex: Graph.NodeIndex, slot: number],
  type: string,
  seen: Followed
): Source => {
  const active = readsAsActive(node)
  if (node.mode === MUTED && !active) {
    return noSource
  }
  if (node.mode === BYPASSED && !active) {
    // From there on the type to look for is the socket's own, not the reader's.
    return Option.match(bypassSocket(node, openSockets(node, conversion), slot, type), {
      onNone: () => noSource,
      onSome: (socket) =>
        Option.match(socket.saved, {
          onNone: () => noSource,
          onSome: (input) =>
            feeding(conversion, vertex, input, soughtType(conversion, vertex, input, socket.type), seen)
        })
    })
  }
  // A handler comes before the server's class of the same name, as in
  // `convertGraph`: the editor registers its own classes after the server's,
  // and each replaces the server's class of its name.
  return Option.match(Record.get(conversion.virtual, node.type), {
    // A node of a class the server does not have is reported as unknown.
    onNone: () => (Record.has(conversion.specs, node.type) ? Source.Output({ node: id, slot }) : noSource),
    onSome: (handler) => {
      const read = conversion.restoreNamed ? restoredByName(node) : node
      const among = ({ around, nodes, vertices }: Siblings): Source =>
        Resolution.match(handler(read, slot, nodes), {
          Follow: (follow) =>
            Option.match(Option.fromUndefinedOr(vertices.get(`${follow.nodeId}`)), {
              onNone: () => noSource,
              onSome: (target) => feeding(conversion, target, follow.input, type, seen)
            }),
          // The editor puts the value into the widgets the node is linked to
          // (`applyFirstWidgetValueToGraph`, ComfyUI_frontend 1.59.6), and
          // nowhere else: an input it reaches through another node, such as a
          // Reroute or a subgraph's input, keeps its own widget's value. `seen`
          // holds this node's output alone when it is linked to the input.
          Value: ({ value }) =>
            HashSet.size(seen) === 1
              ? Source.Value({ found: { node: `${node.id}`, widget: firstWidget(node), value } })
              : noSource,
          Nothing: () => noSource,
          // The editor lets such a node read one of a graph around its own (`resolveVirtualOutput`).
          Unresolved: ({ reason }) =>
            Option.match(around, { onNone: () => Source.Failed({ reason }), onSome: (outer) => among(outer) })
        })
      return among(siblings)
    }
  })
}

/**
 * ComfyUI's editor format, the JSON that File > Save, the workflow browser,
 * the template gallery and a PNG's `workflow` chunk hold, and its conversion
 * to the API format that `POST /prompt` takes.
 *
 * The schema is loose on purpose: it reads the parts the conversion needs
 * and keeps every other key as it is, so a workflow read with it can be
 * written back unchanged. It reads both versions the editor writes: 0.4
 * (links as `[id, from, fromSlot, to, toSlot, type]` tuples, what Save
 * writes for the root graph) and 1 (links as objects, what subgraph
 * definitions use).
 *
 * `toApi` does what the editor does when it queues a workflow, without a
 * browser:
 *
 * - **Widgets.** `widgets_values` holds one entry per widget, in the order
 *   the editor builds them from the node's class, with entries the prompt
 *   never sees: the "control after generate" choice after a seed (two
 *   entries after a choice list with one), and the upload button's value
 *   after the required inputs of a class that uploads. A node that saved
 *   `widgets_values_named` is read by name instead.
 * - **Links.** A linked input becomes `[node, slot]` and replaces the
 *   widget's value. Inputs are matched by name, since an exported file
 *   drops the slots of unlinked widgets.
 * - **Editor-only nodes** go through the `VirtualNodes` handlers: a Reroute
 *   passes its input through, a PrimitiveNode's value goes into the widgets
 *   it feeds, Notes disappear. Native reroutes are drawing only.
 * - **Modes.** A muted node (mode 2) is left out, and the inputs it fed keep
 *   their widget values or are left out. A bypassed node (mode 4) is left
 *   out and its consumers read one of its inputs instead: the one in the
 *   same slot if its type fits, else the first of exactly the consumer's
 *   type, else the first that fits.
 * - **Subgraphs** are expanded, recursively. An inner node's id is the path
 *   of instance ids and its own, joined with `:` (`"12:5"`), as ComfyUI
 *   reports it in progress events. An unlinked subgraph input takes the
 *   instance's promoted widget value.
 * - **Values.** A list value is sent as `{ "__value__": [...] }`, so ComfyUI
 *   does not read it as a link. `_meta.title` is the node's title, or its
 *   class's display name.
 *
 * It refuses what it cannot convert faithfully, listing every case in one
 * `ConversionFailed`: legacy group nodes, classes the server does not have,
 * widget values that do not fit the class, and values the editor rewrites
 * at queue time (`{a|b}` choices and comments in dynamic prompts,
 * `%date%`-style patterns in `filename_prefix`).
 *
 * @since 0.0.0
 */
import { Array, Context, Data, Effect, Graph, HashSet, Option, Predicate, Record, Result, Schema, String } from "effect"
import type { ApiNode } from "./ApiWorkflow.ts"
import * as Format from "./internal/format.ts"
import * as NodeSpec from "./NodeSpec.ts"
import * as Template from "./Template.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

/**
 * A node id: a number, or a string in legacy group nodes.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeId = Schema.Union([Schema.Finite, Schema.String])

/**
 * @since 0.0.0
 * @category models
 */
export type NodeId = typeof NodeId.Type

/**
 * One input socket of a node. `widget` is set when the socket belongs to a
 * widget, which keeps its value in `widgets_values`.
 *
 * @since 0.0.0
 * @category models
 */
export const InputSlot = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    type: Schema.optional(Schema.Unknown),
    link: Schema.optional(Schema.NullOr(Schema.Finite)),
    widget: Schema.optional(Schema.Unknown)
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type InputSlot = typeof InputSlot.Type

/**
 * One output socket of a node.
 *
 * @since 0.0.0
 * @category models
 */
export const OutputSlot = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    type: Schema.optional(Schema.Unknown),
    links: Schema.optional(Schema.NullOr(Schema.Array(Schema.Finite)))
  }),
  Rest
)

/**
 * A node. `type` is its class, or a subgraph's id for a subgraph instance.
 * `mode` 2 is muted and 4 bypassed.
 *
 * @since 0.0.0
 * @category models
 */
export const Node = Schema.StructWithRest(
  Schema.Struct({
    id: NodeId,
    type: Schema.String,
    mode: Schema.optional(Schema.Finite),
    title: Schema.optional(Schema.String),
    inputs: Schema.optional(Schema.Array(InputSlot)),
    outputs: Schema.optional(Schema.Array(OutputSlot)),
    widgets_values: Schema.optional(
      Schema.Union([Schema.Array(Schema.Unknown), Schema.Record(Schema.String, Schema.Unknown)])
    ),
    widgets_values_named: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type Node = typeof Node.Type

const TupleLink = Schema.TupleWithRest(Schema.Tuple([Schema.Finite, NodeId, Schema.Finite, NodeId, Schema.Finite]), [
  Schema.Unknown
])

const ObjectLink = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.Finite,
    origin_id: NodeId,
    origin_slot: Schema.Finite,
    target_id: NodeId,
    target_slot: Schema.Finite
  }),
  Rest
)

/**
 * A link: `[id, from, fromSlot, to, toSlot, type]` in version 0.4, an object
 * with the same fields in version 1.
 *
 * @since 0.0.0
 * @category models
 */
export const Link = Schema.Union([TupleLink, ObjectLink])

/**
 * @since 0.0.0
 * @category models
 */
export type Link = typeof Link.Type

/**
 * One input or output of a subgraph.
 *
 * @since 0.0.0
 * @category models
 */
export const SubgraphSlot = Schema.StructWithRest(
  Schema.Struct({ name: Schema.String, type: Schema.optional(Schema.Unknown) }),
  Rest
)

/**
 * A subgraph definition. Inside it, links from its inputs start at node
 * `-10` and links to its outputs end at node `-20`, each slot indexing
 * `inputs` or `outputs`.
 *
 * @since 0.0.0
 * @category models
 */
export const Subgraph = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String,
    name: Schema.optional(Schema.String),
    inputs: Schema.optional(Schema.Array(SubgraphSlot)),
    outputs: Schema.optional(Schema.Array(SubgraphSlot)),
    nodes: Schema.Array(Node),
    links: Schema.optional(Schema.Array(Link))
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type Subgraph = typeof Subgraph.Type

const Definitions = Schema.StructWithRest(Schema.Struct({ subgraphs: Schema.optional(Schema.Array(Subgraph)) }), Rest)

/**
 * A workflow in the editor's format.
 *
 * @since 0.0.0
 * @category models
 */
export const EditorWorkflow = Schema.StructWithRest(
  Schema.Struct({
    version: Schema.optional(Schema.Finite),
    nodes: Schema.Array(Node),
    links: Schema.optional(Schema.Array(Link)),
    extra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    definitions: Schema.optional(Definitions)
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type EditorWorkflow = typeof EditorWorkflow.Type

/**
 * Whether a workflow is in the editor's format rather than the API format:
 * it has a `nodes` list, which no API-format workflow has.
 *
 * @since 0.0.0
 * @category guards
 */
export const isEditorFormat: (workflow: unknown) => boolean = Format.isEditorFormat

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * One reason a workflow cannot be converted. `node` is the id the node
 * would have in the API format (`"12:5"` inside a subgraph).
 *
 * - `Malformed`: the file is not a readable editor-format workflow.
 * - `GroupNodes`: the workflow uses legacy group nodes. Opening and saving
 *   it in the editor turns them into subgraphs.
 * - `UnknownNodeClass`: the server has no such class, and it is not an
 *   editor-only node with a handler.
 * - `WidgetsMismatch`: the node saved `actual` widget values where its class
 *   has `expected`, so they cannot be matched to inputs (the class changed
 *   since the workflow was saved, or a custom node adds widgets).
 * - `QueueTimeValue`: the editor would rewrite this value when it queues
 *   the workflow, so sending it as saved would run something else.
 * - `Unresolved`: a linked input could not be followed to its source.
 *
 * @since 0.0.0
 * @category errors
 */
export const Problem = Schema.TaggedUnion({
  Malformed: { message: Schema.String },
  GroupNodes: {},
  UnknownNodeClass: { node: Schema.String, classType: Schema.String },
  WidgetsMismatch: { node: Schema.String, classType: Schema.String, expected: Schema.Int, actual: Schema.Int },
  QueueTimeValue: { node: Schema.String, input: Schema.String, reason: Schema.String },
  Unresolved: { node: Schema.String, input: Schema.String, reason: Schema.String }
})

/**
 * @since 0.0.0
 * @category errors
 */
export type Problem = typeof Problem.Type

/**
 * What is wrong, and what to do about it.
 *
 * @since 0.0.0
 * @category errors
 */
export const describeProblem: (problem: Problem) => string = Problem.match({
  Malformed: ({ message }) =>
    `This is not a workflow in ComfyUI's editor format: ${message}. Save it from ComfyUI again (File > Save).`,
  GroupNodes: () =>
    "This workflow uses legacy group nodes. Open it in ComfyUI and save it again to turn them into subgraphs.",
  UnknownNodeClass: ({ classType, node }) => Format.unknownNodeClass(node, classType),
  WidgetsMismatch: ({ actual, classType, expected, node }) =>
    `Node ${node} (${classType}) saved ${actual} widget values where its class has ${expected}. Open it in ComfyUI and save it again.`,
  QueueTimeValue: ({ input, node, reason }) => `Node ${node}'s ${input}: ${reason}.`,
  Unresolved: ({ input, node, reason }) =>
    `Node ${node}'s ${input}: ${reason}. Reconnect it in ComfyUI and save the workflow again.`
})

/**
 * A workflow in the editor's format cannot be converted to the API format.
 * `problems` lists every reason, so they can all be fixed in one pass.
 *
 * @since 0.0.0
 * @category errors
 */
export class ConversionFailed extends Schema.TaggedError<ConversionFailed, { readonly brand: unique symbol }>()(
  "ConversionFailed",
  { problems: Schema.NonEmptyArray(Problem) }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return Array.join(Array.map(this.problems, describeProblem), "\n")
  }
}

const decodeEditor = Schema.decodeUnknownEffect(EditorWorkflow)

/**
 * Reads a workflow in the editor's format.
 *
 * @since 0.0.0
 * @category decoding
 */
export const decode = (workflow: unknown): Effect.Effect<EditorWorkflow, ConversionFailed> =>
  Effect.mapError(
    decodeEditor(workflow),
    (error) =>
      new ConversionFailed({
        problems: [Problem.cases.Malformed.make({ message: error.message })]
      })
  )

const decodeSettings = Schema.decodeUnknownEffect(Template.Settings)

/**
 * The template settings a saved workflow carries under
 * `extra["effect-comfy"]`, which the editor keeps and ignores.
 *
 * @since 0.0.0
 * @category decoding
 */
export const settings = (
  editor: EditorWorkflow
): Effect.Effect<Option.Option<Template.Settings>, Template.TemplateInvalid> =>
  Option.match(Record.get(editor.extra ?? {}, Template.settingsKey), {
    onNone: () => Effect.succeedNone,
    onSome: (raw) =>
      decodeSettings(raw).pipe(
        Effect.asSome,
        Effect.mapError(
          (error) =>
            new Template.TemplateInvalid({
              problems: [Template.Problem.cases.BadSettings.make({ message: error.message })]
            })
        )
      )
  })

// -----------------------------------------------------------------------------
// Editor-only nodes
// -----------------------------------------------------------------------------

/**
 * What an editor-only node's output stands for.
 *
 * - `Follow`: whatever feeds input `input` of node `node` in the same graph
 *   (a Reroute follows its own input).
 * - `Value`: a value for the input it feeds (a PrimitiveNode's).
 * - `Nothing`: the input it feeds keeps its widget value, or is left out.
 * - `Unresolved`: it cannot be followed, for `reason`.
 *
 * @since 0.0.0
 * @category virtual nodes
 */
export const Resolution = Schema.TaggedUnion({
  Follow: { node: NodeId, input: Schema.Int },
  Value: { value: Schema.Unknown },
  Nothing: {},
  Unresolved: { reason: Schema.String }
})

/**
 * @since 0.0.0
 * @category virtual nodes
 */
export type Resolution = typeof Resolution.Type

/**
 * How one class of editor-only node resolves output `slot`, given the node
 * and the other nodes of its graph.
 *
 * @since 0.0.0
 * @category virtual nodes
 */
export type VirtualNode = (node: Node, slot: number, graph: ReadonlyArray<Node>) => Resolution

const isList = Schema.is(Schema.Array(Schema.Unknown))

const firstWidgetValue = (node: Node): Option.Option<unknown> =>
  isList(node.widgets_values) ? Array.get(node.widgets_values, 0) : Option.none()

const followSameSlot: VirtualNode = (node, slot) => Resolution.cases.Follow.make({ node: node.id, input: slot })

const nothing: VirtualNode = () => Resolution.cases.Nothing.make({})

/**
 * The handlers for the editor-only nodes of ComfyUI and of popular custom
 * nodes:
 *
 * - `Reroute`: passes its input through.
 * - `PrimitiveNode`: its value goes into the widgets it feeds.
 * - `Note`, `MarkdownNote`: text only.
 * - KJNodes' `SetNode` and `GetNode`: a GetNode reads what feeds the
 *   SetNode whose name widget matches its own.
 *
 * @since 0.0.0
 * @category virtual nodes
 */
export const builtinVirtualNodes: Readonly<Record<string, VirtualNode>> = {
  Reroute: followSameSlot,
  PrimitiveNode: (node) =>
    Option.match(firstWidgetValue(node), {
      onNone: () => Resolution.cases.Nothing.make({}),
      onSome: (value) => Resolution.cases.Value.make({ value })
    }),
  Note: nothing,
  MarkdownNote: nothing,
  SetNode: followSameSlot,
  GetNode: (node, _slot, graph) =>
    Option.match(
      Option.filter(firstWidgetValue(node), (value) => Predicate.isString(value)),
      {
        onNone: () => Resolution.cases.Unresolved.make({ reason: "the GetNode has no name" }),
        onSome: (name) =>
          Option.match(
            Array.findFirst(
              graph,
              (other) => other.type === "SetNode" && Option.exists(firstWidgetValue(other), (value) => value === name)
            ),
            {
              onNone: () => Resolution.cases.Unresolved.make({ reason: `no SetNode is named "${name}"` }),
              onSome: (set) => Resolution.cases.Follow.make({ node: set.id, input: 0 })
            }
          )
      }
    )
}

/**
 * The handlers `toApi` uses for classes the server does not have. Provide
 * this reference with `builtinVirtualNodes` plus your own to convert
 * workflows that use another custom node's editor-only class.
 *
 * @since 0.0.0
 * @category virtual nodes
 */
export const VirtualNodes = Context.Reference<Readonly<Record<string, VirtualNode>>>(
  "effect-comfy/EditorWorkflow/VirtualNodes",
  { defaultValue: () => builtinVirtualNodes }
)

// -----------------------------------------------------------------------------
// Flattening into one graph
// -----------------------------------------------------------------------------

// The ids LiteGraph gives a subgraph's input and output sides.
const SUBGRAPH_INPUT = "-10"
const SUBGRAPH_OUTPUT = "-20"

const MUTED = 2
const BYPASSED = 4

// A link as the editor saved it, by the ids of its ends.
interface SavedLink {
  readonly origin: string
  readonly originSlot: number
  readonly target: string
  readonly targetSlot: number
}

const isTupleLink = Schema.is(TupleLink)

const savedLink = (link: Link): readonly [number, SavedLink] =>
  isTupleLink(link)
    ? [link[0], { origin: `${link[1]}`, originSlot: link[2], target: `${link[3]}`, targetSlot: link[4] }]
    : [
        link.id,
        {
          origin: `${link.origin_id}`,
          originSlot: link.origin_slot,
          target: `${link.target_id}`,
          targetSlot: link.target_slot
        }
      ]

const linksById = (links: ReadonlyArray<Link> | undefined): ReadonlyMap<number, SavedLink> =>
  new Map(Array.map(links ?? [], (link) => savedLink(link)))

const decodeDefinitions = Schema.decodeUnknownOption(Definitions)

// Every subgraph definition, nested ones included. The editor writes them
// all at the root; nested lists are read too, for files from elsewhere.
const subgraphsOf = (definitions: typeof Definitions.Type | undefined): ReadonlyArray<Subgraph> =>
  Array.flatMap(definitions?.subgraphs ?? [], (subgraph) =>
    Array.prepend(subgraphsOf(Option.getOrUndefined(decodeDefinitions(subgraph["definitions"]))), subgraph)
  )

/**
 * Every class a workflow uses, in its subgraphs too, without the subgraph
 * instances themselves: the classes whose `NodeSpec`s `toApi` needs.
 *
 * @since 0.0.0
 * @category conversion
 */
export const classTypes = (editor: EditorWorkflow): ReadonlyArray<string> => {
  const subgraphs = subgraphsOf(editor.definitions)
  const ids = Array.map(subgraphs, (subgraph) => subgraph.id)
  return Array.dedupe(
    Array.filter(
      Array.map(
        Array.appendAll(
          editor.nodes,
          Array.flatMap(subgraphs, (subgraph) => subgraph.nodes)
        ),
        (node) => node.type
      ),
      (type) => !Array.contains(ids, type)
    )
  )
}

// The nodes of one graph (the root, or one subgraph instance's definition),
// for the editor-only handlers, which look up their siblings by id.
interface Siblings {
  readonly nodes: ReadonlyArray<Node>
  readonly vertices: ReadonlyMap<string, Graph.NodeIndex>
}

/**
 * A vertex of the flattened workflow, its edges being the saved links.
 *
 * - `Node`: an editor node at execution id `id`; an edge into it ends at
 *   the index of the input in `node.inputs`, as the editor numbers slots.
 * - `SubgraphInputs`: a subgraph instance's inputs side. Edges into it end at
 *   the instance's input index, like a node's; subgraph input `k` reads the
 *   instance input `inputs[k]`, or the instance's promoted widget value
 *   `promoted[k]` when that input is not linked.
 * - `SubgraphOutputs`: the instance's outputs side, whose output `k` passes
 *   on what the definition links to its output `k`.
 */
type Vertex = Data.TaggedEnum<{
  Node: { readonly id: string; readonly node: Node; readonly siblings: Siblings }
  SubgraphInputs: {
    readonly inputs: ReadonlyArray<number | undefined>
    readonly promoted: ReadonlyArray<Option.Option<unknown>>
  }
  SubgraphOutputs: {}
}>

const Vertex = Data.taggedEnum<Vertex>()

// Which output of the source feeds which input of the target.
interface Wire {
  readonly originSlot: number
  readonly targetSlot: number
}

type Flat = Graph.DirectedGraph<Vertex, Wire>

// A link to add once every vertex exists, since it can point forward.
interface Pending {
  readonly sources: ReadonlyMap<string, Graph.NodeIndex>
  readonly origin: string
  readonly originSlot: number
  readonly target: Graph.NodeIndex
  readonly targetSlot: number
}

// For each subgraph input, the instance input it reads, by name and else by
// position, as the editor matches them.
const instanceInputs = (subgraph: Subgraph, instance: Node): ReadonlyArray<number | undefined> =>
  Array.map(subgraph.inputs ?? [], (input, slot) =>
    Option.getOrUndefined(
      Option.orElse(
        Array.findFirstIndex(instance.inputs ?? [], (candidate) => candidate.name === input.name),
        () => (slot < (instance.inputs?.length ?? 0) ? Option.some(slot) : Option.none())
      )
    )
  )

// The instance's value for each subgraph input that feeds an inner widget
// (a promoted widget), when the instance input it reads is not linked. The
// instance saves one value per promoted input, in order.
const promotedValues = (
  subgraph: Subgraph,
  instance: Node,
  inputs: ReadonlyArray<number | undefined>
): ReadonlyArray<Option.Option<unknown>> => {
  const links = Array.fromIterable(linksById(subgraph.links).values())
  const feedsWidget = (link: SavedLink) =>
    Array.some(
      subgraph.nodes,
      (node) => `${node.id}` === link.target && Predicate.isNotUndefined(node.inputs?.[link.targetSlot]?.widget)
    )
  const promoted = Array.map(subgraph.inputs ?? [], (_, slot) =>
    Array.some(links, (link) => link.origin === SUBGRAPH_INPUT && link.originSlot === slot && feedsWidget(link))
  )
  const values = isList(instance.widgets_values) ? instance.widgets_values : []
  return Array.map(promoted, (isPromoted, slot) => {
    const input = inputs[slot]
    const linked = input !== undefined && Predicate.isNotNullish(instance.inputs?.[input]?.link)
    return isPromoted && !linked
      ? Array.get(
          values,
          Array.countBy(Array.take(promoted, slot), (earlier) => earlier)
        )
      : Option.none()
  })
}

/**
 * Reads the root graph and, in place of each subgraph instance, its
 * definition's nodes, into one Effect `Graph`, keeping the editor's node
 * order. Muted and bypassed nodes stay in, so the links through them can be
 * followed as the editor does.
 */
const flatten = (editor: EditorWorkflow, definitions: Readonly<Record<string, Subgraph>>): Flat =>
  Graph.directed<Vertex, Wire>((mutable) => {
    const pending: Array<Pending> = []
    const addScope = (
      nodes: ReadonlyArray<Node>,
      links: ReadonlyMap<number, SavedLink>,
      path: ReadonlyArray<string>,
      boundary: { readonly inputs: Graph.NodeIndex; readonly outputs: Graph.NodeIndex } | undefined
    ): void => {
      // Where an edge from a node of this graph starts, and where one into it ends.
      const sources = new Map<string, Graph.NodeIndex>()
      const targets = new Map<string, Graph.NodeIndex>()
      const siblings: Siblings = { nodes, vertices: targets }
      if (boundary !== undefined) {
        sources.set(SUBGRAPH_INPUT, boundary.inputs)
      }
      for (const node of nodes) {
        const id = `${node.id}`
        const definition = definitions[node.type]
        if (definition !== undefined && node.mode !== MUTED && node.mode !== BYPASSED) {
          const inputs = instanceInputs(definition, node)
          const inner = {
            inputs: Graph.addNode(
              mutable,
              Vertex.SubgraphInputs({ inputs, promoted: promotedValues(definition, node, inputs) })
            ),
            outputs: Graph.addNode(mutable, Vertex.SubgraphOutputs())
          }
          addScope(definition.nodes, linksById(definition.links), [...path, id], inner)
          targets.set(id, inner.inputs)
          sources.set(id, inner.outputs)
        } else {
          const vertex = Graph.addNode(mutable, Vertex.Node({ id: Array.join([...path, id], ":"), node, siblings }))
          targets.set(id, vertex)
          sources.set(id, vertex)
        }
      }
      // A node's input follows the link it names; a link that names no
      // input, as editors leave behind, is not followed.
      for (const node of nodes) {
        const target = targets.get(`${node.id}`)
        for (const [targetSlot, input] of (node.inputs ?? []).entries()) {
          const link = Predicate.isNotNullish(input.link) ? links.get(input.link) : undefined
          if (target !== undefined && link !== undefined) {
            pending.push({ sources, origin: link.origin, originSlot: link.originSlot, target, targetSlot })
          }
        }
      }
      if (boundary !== undefined) {
        for (const link of links.values()) {
          if (link.target === SUBGRAPH_OUTPUT) {
            pending.push({
              sources,
              origin: link.origin,
              originSlot: link.originSlot,
              target: boundary.outputs,
              targetSlot: link.targetSlot
            })
          }
        }
      }
    }
    addScope(editor.nodes, linksById(editor.links), [], undefined)
    for (const { origin, originSlot, sources, target, targetSlot } of pending) {
      const source = sources.get(origin)
      if (source !== undefined) {
        Graph.addEdge(mutable, source, target, { originSlot, targetSlot })
      }
    }
  })

// -----------------------------------------------------------------------------
// Following links
// -----------------------------------------------------------------------------

// Where an input's value comes from.
const Source = Schema.TaggedUnion({
  Output: { node: Schema.String, slot: Schema.Int },
  Value: { value: Schema.Unknown },
  Nothing: {},
  Failed: { reason: Schema.String }
})

type Source = typeof Source.Type

const noSource: Source = Source.cases.Nothing.make({})

interface Conversion {
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly virtual: Readonly<Record<string, VirtualNode>>
  readonly graph: Flat
}

const typeName = (type: unknown): string => (Predicate.isString(type) ? type : "")

const isAny = (type: string) => type === "*" || type === ""

// LiteGraph's check: `*` or no type fits anything, otherwise any shared
// member of the comma-separated lists, ignoring case.
const fits = (a: string, b: string): boolean =>
  isAny(a) ||
  isAny(b) ||
  Array.some(String.split(String.toLowerCase(a), ","), (type) =>
    Array.contains(String.split(String.toLowerCase(b), ","), type)
  )

// The input of a bypassed node that stands in for its output `slot`, read
// by an input of type `type`: its index in the node's inputs.
const bypassInput = (node: Node, slot: number, type: string): Option.Option<number> => {
  const inputs = node.inputs ?? []
  const same = Option.map(Array.get(inputs, slot), () => slot)
  if (isAny(type)) {
    return Option.orElse(same, () => (Array.isReadonlyArrayNonEmpty(inputs) ? Option.some(0) : Option.none()))
  }
  const output = typeName(node.outputs?.[slot]?.type)
  const fitsBoth = (input: InputSlot) => fits(typeName(input.type), output) && fits(typeName(input.type), type)
  return Option.filter(same, (index) => fitsBoth(inputs[index] ?? { name: "" })).pipe(
    Option.orElse(() => Array.findFirstIndex(inputs, (input) => typeName(input.type) === type)),
    Option.orElse(() => Array.findFirstIndex(inputs, (input) => fitsBoth(input)))
  )
}

// What feeds input `slot` of `vertex`, for an input of type `type`. `seen`
// holds the outputs already followed: meeting one again means the links loop.
const feeding = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  slot: number,
  type: string,
  seen: HashSet.HashSet<string>
): Source =>
  Option.match(
    Array.findFirst(Graph.incomingEdges(conversion.graph, vertex), (index) =>
      Option.exists(Graph.getEdge(conversion.graph, index), (edge) => edge.data.targetSlot === slot)
    ).pipe(Option.flatMap((index) => Graph.getEdge(conversion.graph, index))),
    {
      onNone: () => noSource,
      onSome: (edge) => following(conversion, edge.source, edge.data.originSlot, type, seen)
    }
  )

// What output `slot` of `vertex` gives an input of type `type`.
const following = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  slot: number,
  type: string,
  seen: HashSet.HashSet<string>
): Source => {
  const key = `${vertex}:${slot}`
  if (HashSet.has(seen, key)) {
    return Source.cases.Failed.make({ reason: "its links form a loop" })
  }
  const next = HashSet.add(seen, key)
  return Option.match(Graph.getNode(conversion.graph, vertex), {
    onNone: () => noSource,
    onSome: Vertex.$match({
      SubgraphOutputs: () => feeding(conversion, vertex, slot, type, next),
      SubgraphInputs: ({ inputs, promoted }) => {
        const input = inputs[slot]
        const fed = input === undefined ? noSource : feeding(conversion, vertex, input, type, next)
        return Source.guards.Nothing(fed)
          ? Option.match(promoted[slot] ?? Option.none(), {
              onNone: () => fed,
              onSome: (value) => Source.cases.Value.make({ value })
            })
          : fed
      },
      Node: (node) => followingNode(conversion, vertex, node, slot, type, next)
    })
  })
}

const followingNode = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  { id, node, siblings }: Data.TaggedEnum.Value<Vertex, "Node">,
  slot: number,
  type: string,
  seen: HashSet.HashSet<string>
): Source => {
  if (node.mode === MUTED) {
    return noSource
  }
  if (node.mode === BYPASSED) {
    return Option.match(bypassInput(node, slot, type), {
      onNone: () => noSource,
      onSome: (input) => feeding(conversion, vertex, input, type, seen)
    })
  }
  if (Record.has(conversion.specs, node.type)) {
    return Source.cases.Output.make({ node: id, slot })
  }
  const handler = Option.getOrUndefined(Record.get(conversion.virtual, node.type))
  if (handler === undefined) {
    // The node itself is reported as an unknown class.
    return noSource
  }
  return Resolution.match(handler(node, slot, siblings.nodes), {
    Follow: (follow) => {
      const target = siblings.vertices.get(`${follow.node}`)
      return target === undefined ? noSource : feeding(conversion, target, follow.input, type, seen)
    },
    Value: ({ value }) => Source.cases.Value.make({ value }),
    Nothing: () => noSource,
    Unresolved: ({ reason }) => Source.cases.Failed.make({ reason })
  })
}

// -----------------------------------------------------------------------------
// Widgets
// -----------------------------------------------------------------------------

const isWidget = (slot: NodeSpec.InputSlot) => !slot.forceInput && NodeSpec.takesValue(slot.spec)

const one: ReadonlyArray<undefined> = [undefined]
const two: ReadonlyArray<undefined> = [undefined, undefined]
const none: ReadonlyArray<undefined> = []

// The entries the editor saves after a widget's own value: its "control
// after generate" choice, and a choice list's filter.
const extrasAfter = (spec: NodeSpec.InputSpec): ReadonlyArray<undefined> =>
  NodeSpec.InputSpec.match(spec, {
    Int: ({ control }) => (control ? one : none),
    Float: ({ control }) => (control ? one : none),
    Combo: ({ control }) => (control ? two : none),
    String: () => none,
    Boolean: () => none,
    Link: () => none,
    Dynamic: () => none,
    Opaque: () => none
  })

const uploads = (slot: NodeSpec.InputSlot) =>
  NodeSpec.InputSpec.guards.Combo(slot.spec) && slot.spec.upload !== undefined

// The input each saved widget value belongs to, `undefined` for the entries
// the prompt never sees. A class that uploads gets an `upload` button after
// its required inputs.
const widgetEntries = (slots: ReadonlyArray<NodeSpec.InputSlot>): ReadonlyArray<string | undefined> =>
  Array.flatMap(
    Array.filter(slots, (slot) => isWidget(slot)),
    (slot: NodeSpec.InputSlot): ReadonlyArray<string | undefined> => [slot.name, ...extrasAfter(slot.spec)]
  )

const widgetLayout = (spec: NodeSpec.NodeSpec): ReadonlyArray<string | undefined> => {
  const required = Array.filter(spec.inputs, (slot) => slot.required)
  const optional = Array.filter(spec.inputs, (slot) => !slot.required)
  const button = Array.some(spec.inputs, (slot) => uploads(slot)) ? one : none
  return [...widgetEntries(required), ...button, ...widgetEntries(optional)]
}

const decodeLength = Schema.decodeUnknownOption(Schema.Int)

// The saved values in order. Some custom nodes save an object with
// numbered keys and a `length`.
const positional = (values: Node["widgets_values"]): Option.Option<ReadonlyArray<unknown>> => {
  if (values === undefined) {
    return Option.some([])
  }
  if (isList(values)) {
    return Option.some(values)
  }
  return Option.map(decodeLength(values["length"]), (length) =>
    length <= 0 ? [] : Array.makeBy(length, (index) => values[`${index}`])
  )
}

// Each widget's saved value, by input name.
const widgetValues = (
  node: Node,
  id: string,
  spec: NodeSpec.NodeSpec
): Result.Result<Readonly<Record<string, unknown>>, Problem> => {
  const layout = widgetLayout(spec)
  const names = Array.filter(layout, (entry) => Predicate.isString(entry))
  const byName = (values: Readonly<Record<string, unknown>>) =>
    Result.succeed(Record.filter(values, (_, name) => Array.contains(names, name)))
  if (node.widgets_values_named !== undefined) {
    return byName(node.widgets_values_named)
  }
  return Option.match(positional(node.widgets_values), {
    // An object keyed by widget name.
    onNone: () => byName(isList(node.widgets_values) ? {} : (node.widgets_values ?? {})),
    onSome: (values) =>
      values.length === layout.length
        ? Result.succeed(
            Record.fromEntries(
              Array.filterMap(Array.zip(layout, values), ([name, value]) =>
                name === undefined ? Result.failVoid : Result.succeed([name, value] as const)
              )
            )
          )
        : Result.fail(
            Problem.cases.WidgetsMismatch.make({
              node: id,
              classType: spec.classType,
              expected: layout.length,
              actual: values.length
            })
          )
  })
}

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

// A list would read as a link; ComfyUI unwraps `__value__`.
const wrapList = (value: unknown): unknown => (Array.isArray(value) ? { __value__: value } : value)

const choicesOrComments = /\{[^{}]*\|[^{}]*\}|\/\/|\/\*/
const replacements = /%[^%]+%/

// Why the editor would rewrite this value when it queues the workflow.
const queueTimeReason = (slot: NodeSpec.InputSlot, value: unknown): Option.Option<string> => {
  if (!Predicate.isString(value)) {
    return Option.none()
  }
  if (NodeSpec.InputSpec.guards.String(slot.spec) && slot.spec.dynamicPrompts && choicesOrComments.test(value)) {
    return Option.some(
      "the editor picks one of each {a|b} and drops comments here when it queues; write the text it should send"
    )
  }
  if (slot.name === "filename_prefix" && replacements.test(value)) {
    return Option.some("the editor fills in %…% patterns here when it queues; write the prefix it should send")
  }
  return Option.none()
}

// -----------------------------------------------------------------------------
// Converting
// -----------------------------------------------------------------------------

interface Converted {
  readonly nodes: ReadonlyArray<readonly [string, ApiNode]>
  readonly problems: ReadonlyArray<Problem>
}

const converted = (nodes: ReadonlyArray<readonly [string, ApiNode]>, problems: ReadonlyArray<Problem>): Converted => ({
  nodes,
  problems
})

const slotType = (input: InputSlot | undefined, slot: NodeSpec.InputSlot): string =>
  input !== undefined && Predicate.isString(input.type)
    ? input.type
    : NodeSpec.InputSpec.match(slot.spec, {
        Link: ({ types }) => Array.join(types, ","),
        Int: () => "INT",
        Float: () => "FLOAT",
        String: () => "STRING",
        Boolean: () => "BOOLEAN",
        Combo: () => "COMBO",
        Dynamic: ({ type }) => type,
        Opaque: ({ type }) => type
      })

// One real node, with its inputs resolved.
const convertNode = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  { id, node }: Data.TaggedEnum.Value<Vertex, "Node">,
  spec: NodeSpec.NodeSpec
): Converted => {
  const widgets = widgetValues(node, id, spec)
  const saved = Result.getOrElse(widgets, () => ({}))
  const editorInputs = node.inputs ?? []
  const feedingInput = (index: number, type: string) => feeding(conversion, vertex, index, type, HashSet.empty())
  const value = (slot: NodeSpec.InputSlot, raw: unknown): Result.Result<unknown, Problem> =>
    Option.match(queueTimeReason(slot, raw), {
      onNone: () => Result.succeed(wrapList(raw)),
      onSome: (reason) => Result.fail(Problem.cases.QueueTimeValue.make({ node: id, input: slot.name, reason }))
    })
  const fromWidget = (slot: NodeSpec.InputSlot) => Option.map(Record.get(saved, slot.name), (raw) => value(slot, raw))
  const inputs = Array.filterMap(spec.inputs, (slot) => {
    const index = Array.findFirstIndex(editorInputs, (input) => input.name === slot.name)
    const source = Option.match(index, {
      onNone: () => noSource,
      onSome: (i) => feedingInput(i, slotType(editorInputs[i], slot))
    })
    const resolved = Source.match(source, {
      Output: ({ node: origin, slot: originSlot }) => Option.some(Result.succeed<unknown>([origin, originSlot])),
      Value: ({ value: given }) => Option.some(value(slot, given)),
      Nothing: () => fromWidget(slot),
      Failed: ({ reason }) =>
        Option.some(Result.fail(Problem.cases.Unresolved.make({ node: id, input: slot.name, reason })))
    })
    return Option.match(resolved, {
      onNone: () => Result.failVoid,
      onSome: (result) => Result.succeed(Result.map(result, (v) => [slot.name, v] as const))
    })
  })
  // Inputs a dynamic input expanded into, such as `values.value0`, are linked
  // sockets the class does not list.
  const dynamic = Array.filterMap(editorInputs, (input, index) =>
    Array.some(spec.inputs, (slot) => slot.name === input.name)
      ? Result.failVoid
      : Source.match(feedingInput(index, typeName(input.type)), {
          Output: ({ node: origin, slot }) => Result.succeed(Result.succeed([input.name, [origin, slot]] as const)),
          Value: ({ value: given }) => Result.succeed(Result.succeed([input.name, wrapList(given)] as const)),
          Nothing: () => Result.failVoid,
          Failed: ({ reason }) =>
            Result.succeed(Result.fail(Problem.cases.Unresolved.make({ node: id, input: input.name, reason })))
        })
  )
  const [resolved, unresolved] = Array.separate([...inputs, ...dynamic])
  const problems = [...(Result.isFailure(widgets) ? [widgets.failure] : []), ...unresolved]
  return converted(
    [
      [
        id,
        {
          class_type: spec.classType,
          inputs: Record.fromEntries(resolved),
          _meta: { title: node.title ?? spec.displayName }
        }
      ]
    ],
    problems
  )
}

// Every node the editor would queue, in its order: not muted or bypassed, not
// editor-only, and not a subgraph instance, whose inner nodes stand in for it.
const convertGraph = (conversion: Conversion): Converted => {
  const parts = Array.map(Array.fromIterable(Graph.entries(Graph.nodes(conversion.graph))), ([vertex, data]) =>
    Vertex.$match(data, {
      SubgraphInputs: () => converted([], []),
      SubgraphOutputs: () => converted([], []),
      Node: (found): Converted => {
        const { id, node } = found
        if (node.mode === MUTED || node.mode === BYPASSED || Record.has(conversion.virtual, node.type)) {
          return converted([], [])
        }
        return Option.match(Record.get(conversion.specs, node.type), {
          onNone: () => converted([], [Problem.cases.UnknownNodeClass.make({ node: id, classType: node.type })]),
          onSome: (spec) => convertNode(conversion, vertex, found, spec)
        })
      }
    })
  )
  return converted(
    Array.flatMap(parts, (part) => part.nodes),
    Array.flatMap(parts, (part) => part.problems)
  )
}

const decodeGroups = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const isGroupNodeType = (type: string) => String.startsWith("workflow>")(type) || String.startsWith("workflow/")(type)

const usesGroupNodes = (editor: EditorWorkflow): boolean =>
  Option.exists(decodeGroups(editor.extra?.["groupNodes"]), (groups) => !Record.isEmptyReadonlyRecord(groups)) ||
  Array.some(editor.nodes, (node) => isGroupNodeType(node.type))

/**
 * Converts a workflow in the editor's format to the API format, with the
 * `NodeSpec`s of its classes (`classTypes` lists them). Editor-only classes
 * the server does not have are resolved by `VirtualNodes`.
 *
 * @since 0.0.0
 * @category conversion
 */
export const toApi = Effect.fnUntraced(function* (
  editor: EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<Record<string, ApiNode>, ConversionFailed> {
  if (usesGroupNodes(editor)) {
    return yield* new ConversionFailed({ problems: [Problem.cases.GroupNodes.make({})] })
  }
  const definitions = Record.fromEntries(
    Array.map(subgraphsOf(editor.definitions), (subgraph) => [subgraph.id, subgraph] as const)
  )
  const result = convertGraph({ specs, virtual: yield* VirtualNodes, graph: flatten(editor, definitions) })
  if (Array.isReadonlyArrayNonEmpty(result.problems)) {
    return yield* new ConversionFailed({ problems: result.problems })
  }
  return Record.fromEntries(result.nodes)
})

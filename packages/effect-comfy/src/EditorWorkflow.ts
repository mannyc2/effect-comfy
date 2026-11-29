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
import { Array, Context, Effect, Option, Predicate, Record, Result, Schema, SchemaIssue, String } from "effect"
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
    "This workflow uses legacy group nodes; open it in ComfyUI and save it again to turn them into subgraphs",
  UnknownNodeClass: ({ classType, node }) => Format.unknownNodeClass(node, classType),
  WidgetsMismatch: ({ actual, classType, expected, node }) =>
    `Node ${node} (${classType}) saved ${actual} widget values where its class has ${expected}; open it in ComfyUI and save it again`,
  QueueTimeValue: ({ input, node, reason }) => `Node ${node}'s ${input}: ${reason}`,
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
        problems: [Problem.cases.Malformed.make({ message: SchemaIssue.makeFormatterDefault()(error.issue) })]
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
              problems: [
                Template.Problem.cases.BadSettings.make({ message: SchemaIssue.makeFormatterDefault()(error.issue) })
              ]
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
    Option.match(Option.filter(firstWidgetValue(node), Predicate.isString), {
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
    })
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
// Reading the graph
// -----------------------------------------------------------------------------

// The ids LiteGraph gives a subgraph's input and output sides.
const SUBGRAPH_INPUT = "-10"
const SUBGRAPH_OUTPUT = "-20"

const MUTED = 2
const BYPASSED = 4

// Deeper than any real chain of reroutes and subgraphs; past it, links loop.
const MAX_DEPTH = 256

interface Edge {
  readonly origin: string
  readonly originSlot: number
  readonly target: string
  readonly targetSlot: number
}

const isTupleLink = Schema.is(TupleLink)

const edgeOf = (link: Link): readonly [string, Edge] =>
  isTupleLink(link)
    ? [`${link[0]}`, { origin: `${link[1]}`, originSlot: link[2], target: `${link[3]}`, targetSlot: link[4] }]
    : [
        `${link.id}`,
        {
          origin: `${link.origin_id}`,
          originSlot: link.origin_slot,
          target: `${link.target_id}`,
          targetSlot: link.target_slot
        }
      ]

interface Graph {
  readonly nodes: ReadonlyArray<Node>
  readonly byId: Readonly<Record<string, Node>>
  readonly edges: Readonly<Record<string, Edge>>
}

const graphOf = (nodes: ReadonlyArray<Node>, links: ReadonlyArray<Link> | undefined): Graph => ({
  nodes,
  byId: Record.fromEntries(Array.map(nodes, (node) => [`${node.id}`, node] as const)),
  edges: Record.fromEntries(Array.map(links ?? [], edgeOf))
})

interface Definition {
  readonly subgraph: Subgraph
  readonly graph: Graph
  // For each subgraph input, whether it has a promoted widget: it feeds an
  // inner widget. The instance saves one value per such input, in order.
  readonly promoted: ReadonlyArray<boolean>
}

const decodeDefinitions = Schema.decodeUnknownOption(Definitions)

// Every subgraph definition, nested ones included. The editor writes them
// all at the root; nested lists are read too, for files from elsewhere.
const subgraphsOf = (definitions: typeof Definitions.Type | undefined): ReadonlyArray<Subgraph> =>
  Array.flatMap(definitions?.subgraphs ?? [], (subgraph) =>
    Array.prepend(subgraphsOf(Option.getOrUndefined(decodeDefinitions(subgraph["definitions"]))), subgraph)
  )

const definitionOf = (subgraph: Subgraph): Definition => {
  const graph = graphOf(subgraph.nodes, subgraph.links)
  const feedsWidget = (edge: Edge) =>
    Predicate.isNotUndefined(graph.byId[edge.target]?.inputs?.[edge.targetSlot]?.widget)
  return {
    subgraph,
    graph,
    promoted: Array.map(subgraph.inputs ?? [], (_, index) =>
      Array.some(
        Record.values(graph.edges),
        (edge) => edge.origin === SUBGRAPH_INPUT && edge.originSlot === index && feedsWidget(edge)
      )
    )
  }
}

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

// One graph being converted: the root, or a subgraph instance's definition.
interface Scope {
  readonly path: ReadonlyArray<string>
  readonly graph: Graph
  readonly host?: { readonly node: Node; readonly definition: Definition; readonly scope: Scope } | undefined
}

interface Context {
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly virtual: Readonly<Record<string, VirtualNode>>
  readonly definitions: Readonly<Record<string, Definition>>
}

const executionId = (scope: Scope, node: NodeId) => Array.join([...scope.path, `${node}`], ":")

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
// by an input of type `type`.
const bypassInput = (node: Node, slot: number, type: string): Option.Option<InputSlot> => {
  const inputs = node.inputs ?? []
  const same = Array.get(inputs, slot)
  if (isAny(type)) {
    return Option.orElse(same, () => Array.get(inputs, 0))
  }
  const output = typeName(node.outputs?.[slot]?.type)
  const fitsBoth = (input: InputSlot) => fits(typeName(input.type), output) && fits(typeName(input.type), type)
  return Option.filter(same, fitsBoth).pipe(
    Option.orElse(() => Array.findFirst(inputs, (input) => typeName(input.type) === type)),
    Option.orElse(() => Array.findFirst(inputs, fitsBoth))
  )
}

const instanceScope = (scope: Scope, node: Node, definition: Definition): Scope => ({
  path: [...scope.path, `${node.id}`],
  graph: definition.graph,
  host: { node, definition, scope }
})

const followInput = (
  context: Context,
  scope: Scope,
  input: InputSlot | undefined,
  type: string,
  depth: number
): Source => (Predicate.isNotNullish(input?.link) ? followLink(context, scope, input.link, type, depth + 1) : noSource)

const followLink = (context: Context, scope: Scope, link: number, type: string, depth: number): Source => {
  const edge = scope.graph.edges[`${link}`]
  return edge === undefined ? noSource : followOutput(context, scope, edge.origin, edge.originSlot, type, depth)
}

// What output `slot` of node `origin` gives an input of type `type`.
const followOutput = (
  context: Context,
  scope: Scope,
  origin: string,
  slot: number,
  type: string,
  depth: number
): Source => {
  if (depth > MAX_DEPTH) {
    return Source.cases.Failed.make({ reason: "its links form a loop" })
  }
  if (origin === SUBGRAPH_INPUT) {
    return followSubgraphInput(context, scope, slot, type, depth)
  }
  const node = scope.graph.byId[origin]
  if (node === undefined || node.mode === MUTED) {
    return noSource
  }
  if (node.mode === BYPASSED) {
    return Option.match(bypassInput(node, slot, type), {
      onNone: () => noSource,
      onSome: (input) => followInput(context, scope, input, type, depth)
    })
  }
  if (Record.has(context.specs, node.type)) {
    return Source.cases.Output.make({ node: executionId(scope, node.id), slot })
  }
  const definition = context.definitions[node.type]
  if (definition !== undefined) {
    const inner = instanceScope(scope, node, definition)
    const edge = Array.findFirst(
      Record.values(definition.graph.edges),
      (e) => e.target === SUBGRAPH_OUTPUT && e.targetSlot === slot
    )
    return Option.match(edge, {
      onNone: () => noSource,
      onSome: (e) => followOutput(context, inner, e.origin, e.originSlot, type, depth + 1)
    })
  }
  const handler = context.virtual[node.type]
  if (handler === undefined) {
    // The node itself is reported as an unknown class.
    return noSource
  }
  return Resolution.match(handler(node, slot, scope.graph.nodes), {
    Follow: (follow) =>
      followInput(context, scope, scope.graph.byId[`${follow.node}`]?.inputs?.[follow.input], type, depth),
    Value: ({ value }) => Source.cases.Value.make({ value }),
    Nothing: () => noSource,
    Unresolved: ({ reason }) => Source.cases.Failed.make({ reason })
  })
}

// An inner input fed by the subgraph's input `slot`: what feeds the
// instance's matching input, or the instance's promoted widget value.
const followSubgraphInput = (context: Context, scope: Scope, slot: number, type: string, depth: number): Source => {
  const host = scope.host
  if (host === undefined) {
    return noSource
  }
  const name = host.definition.subgraph.inputs?.[slot]?.name
  const input = Option.getOrUndefined(
    Option.orElse(
      Array.findFirst(host.node.inputs ?? [], (candidate) => candidate.name === name),
      () => Array.get(host.node.inputs ?? [], slot)
    )
  )
  if (Predicate.isNotNullish(input?.link)) {
    return followInput(context, host.scope, input, type, depth)
  }
  const promoted = host.definition.promoted
  if (promoted[slot] !== true || !isList(host.node.widgets_values)) {
    return noSource
  }
  const index = Array.filter(Array.take(promoted, slot), Boolean).length
  return Option.match(Array.get(host.node.widgets_values, index), {
    onNone: () => noSource,
    onSome: (value) => Source.cases.Value.make({ value })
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
  Array.flatMap(Array.filter(slots, isWidget), (slot: NodeSpec.InputSlot): ReadonlyArray<string | undefined> => [
    slot.name,
    ...extrasAfter(slot.spec)
  ])

const widgetLayout = (spec: NodeSpec.NodeSpec): ReadonlyArray<string | undefined> => {
  const required = Array.filter(spec.inputs, (slot) => slot.required)
  const optional = Array.filter(spec.inputs, (slot) => !slot.required)
  const button = Array.some(spec.inputs, uploads) ? one : none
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
  const names = Array.filter(layout, Predicate.isString)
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
  readonly nodes: ReadonlyArray<readonly [string, Template.ApiNode]>
  readonly problems: ReadonlyArray<Problem>
}

const converted = (
  nodes: ReadonlyArray<readonly [string, Template.ApiNode]>,
  problems: ReadonlyArray<Problem>
): Converted => ({ nodes, problems })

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
const convertNode = (context: Context, scope: Scope, node: Node, spec: NodeSpec.NodeSpec): Converted => {
  const id = executionId(scope, node.id)
  const widgets = widgetValues(node, id, spec)
  const saved = Result.getOrElse(widgets, () => ({}))
  const editorInput = (name: string) => Array.findFirst(node.inputs ?? [], (input) => input.name === name)
  const value = (slot: NodeSpec.InputSlot, raw: unknown): Result.Result<unknown, Problem> =>
    Option.match(queueTimeReason(slot, raw), {
      onNone: () => Result.succeed(wrapList(raw)),
      onSome: (reason) => Result.fail(Problem.cases.QueueTimeValue.make({ node: id, input: slot.name, reason }))
    })
  const fromWidget = (slot: NodeSpec.InputSlot) => Option.map(Record.get(saved, slot.name), (raw) => value(slot, raw))
  const inputs = Array.filterMap(spec.inputs, (slot) => {
    const input = Option.getOrUndefined(editorInput(slot.name))
    const resolved = Source.match(followInput(context, scope, input, slotType(input, slot), 0), {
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
  const dynamic = Array.filterMap(node.inputs ?? [], (input) =>
    Array.some(spec.inputs, (slot) => slot.name === input.name)
      ? Result.failVoid
      : Source.match(followInput(context, scope, input, typeName(input.type), 0), {
          Output: ({ node: origin, slot }) => Result.succeed(Result.succeed([input.name, [origin, slot]] as const)),
          Value: ({ value: given }) => Result.succeed(Result.succeed([input.name, wrapList(given)] as const)),
          Nothing: () => Result.failVoid,
          Failed: ({ reason }) =>
            Result.succeed(Result.fail(Problem.cases.Unresolved.make({ node: id, input: input.name, reason })))
        })
  )
  const all = [...inputs, ...dynamic]
  const problems = [...(Result.isFailure(widgets) ? [widgets.failure] : []), ...Array.getFailures(all)]
  return converted(
    [
      [
        id,
        {
          class_type: spec.classType,
          inputs: Record.fromEntries(Array.getSuccesses(all)),
          _meta: { title: node.title ?? spec.displayName }
        }
      ]
    ],
    problems
  )
}

const convertGraph = (context: Context, scope: Scope): Converted => {
  const parts = Array.map(scope.graph.nodes, (node): Converted => {
    if (node.mode === MUTED || node.mode === BYPASSED) {
      return converted([], [])
    }
    const definition = context.definitions[node.type]
    if (definition !== undefined) {
      return convertGraph(context, instanceScope(scope, node, definition))
    }
    const spec = context.specs[node.type]
    if (spec !== undefined) {
      return convertNode(context, scope, node, spec)
    }
    if (Record.has(context.virtual, node.type)) {
      return converted([], [])
    }
    return converted(
      [],
      [Problem.cases.UnknownNodeClass.make({ node: executionId(scope, node.id), classType: node.type })]
    )
  })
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
): Effect.fn.Return<Record<string, Template.ApiNode>, ConversionFailed> {
  if (usesGroupNodes(editor)) {
    return yield* new ConversionFailed({ problems: [Problem.cases.GroupNodes.make({})] })
  }
  const context: Context = {
    specs,
    virtual: yield* VirtualNodes,
    definitions: Record.fromEntries(
      Array.map(subgraphsOf(editor.definitions), (subgraph) => [subgraph.id, definitionOf(subgraph)] as const)
    )
  }
  const result = convertGraph(context, { path: [], graph: graphOf(editor.nodes, editor.links) })
  if (Array.isReadonlyArrayNonEmpty(result.problems)) {
    return yield* new ConversionFailed({ problems: result.problems })
  }
  return Record.fromEntries(result.nodes)
})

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
 *   entries after a choice list with one), a bounding box's fields. The
 *   editor draws its own widgets for types of its own (a color, a curve, a
 *   painted mask), which the class's spec cannot tell from links, and some
 *   send something other than what they hold. A DynamicCombo's value is
 *   followed by the widgets of the option it holds, and a DynamicGroup's row
 *   count, never sent, by its rows' widgets. After the class's inputs come
 *   the widgets the editor's extensions add: an upload button, a 3D view,
 *   a CustomCombo's options. Values saved past the widgets of one of
 *   ComfyUI's classes are skipped, as the editor skips them; for a custom
 *   node's class, only `null`s are. A node whose values do not fit by
 *   position but saved `widgets_values_named`, or that saved an object keyed
 *   by name in place of the list, is read by name instead.
 * - **Links.** A linked input becomes `[node, slot]` and replaces the
 *   widget's value. Inputs are matched by name, since an exported file
 *   drops the slots of unlinked widgets.
 * - **Editor-only nodes** go through the `VirtualNodes` handlers: a Reroute
 *   passes its input through, a PrimitiveNode's value goes into the widgets
 *   it is linked to (an input it reaches through another node, such as a
 *   Reroute, keeps its own widget's value), Notes disappear. Native reroutes
 *   are drawing only.
 * - **Modes.** A muted node (mode 2) is left out, and the inputs it fed keep
 *   their widget values or are left out. A bypassed node (mode 4) is left
 *   out and its consumers read one of its inputs instead: the one in the
 *   same slot if its type fits, else the first of exactly the consumer's
 *   type, else the first that fits. As in the editor, a PrimitiveNode's
 *   value goes into its widgets whatever its mode, and a bypassed KJNodes
 *   GetNode still reads its SetNode.
 * - **Subgraphs** are expanded, recursively. An inner node's id is the path
 *   of instance ids and its own, joined with `:` (`"12:5"`), as ComfyUI
 *   reports it in progress events. A subgraph input that feeds an inner
 *   widget, or a nested instance's, shows as a widget on the instance; when
 *   the instance's input is not linked, every inner input it feeds, widget or
 *   socket, takes that widget's value as it is: the one the instance saved,
 *   or else the one the nested instance saved, or else the inner widget's
 *   own. Like the editor, which keeps node ids unique across a workflow when
 *   it opens one, an inner node whose id a root node or an earlier
 *   definition's node already has is renumbered after `last_node_id`. The
 *   editor leaves out what is inside a muted or bypassed instance of the root
 *   graph, but queues the inside of one nested in a subgraph, as if active,
 *   while its consumers still read past it.
 * - **Values.** A list value is sent as `{ "__value__": [...] }`, so ComfyUI
 *   does not read it as a link. A dynamic prompt is sent as the editor sends
 *   it: without its comments, a `{a}` of one option replaced by it, and
 *   `\{`, `\}` and `\|` unescaped. `_meta.title` is the node's title, or its
 *   class's display name.
 *
 * It refuses what it cannot convert faithfully, listing every case in one
 * `ConversionFailed`: legacy group nodes, a subgraph that contains itself
 * (which the editor cannot queue either), classes the server does not have,
 * widget values that do not fit the class, and values the editor makes at
 * queue time (a `{a|b}` choice in a dynamic prompt, which it makes at
 * random, a `%date:…%` or `%Node.widget%` pattern in the `filename_prefix`
 * of a class it fills them in for, such as SaveImage, Load3D's render of its
 * 3D viewer, WebcamCapture's picture).
 *
 * @since 0.0.0
 */
import {
  Array,
  Context,
  Data,
  Effect,
  Graph,
  HashSet,
  Option,
  pipe,
  Predicate,
  Record,
  Result,
  Schema,
  String
} from "effect"
import type { ApiNode } from "./ApiWorkflow.ts"
import * as EditorInputs from "./internal/editorInputs.ts"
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
 * **Example** (Telling the two formats apart)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * EditorWorkflow.isEditorFormat(Samples.txt2imgEditor) // => true
 * EditorWorkflow.isEditorFormat(Samples.txt2img) // => false
 * ```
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
 * - `Malformed`: the file is not a readable editor-format workflow, or a
 *   subgraph in it contains itself.
 * - `GroupNodes`: the workflow uses legacy group nodes. Opening and saving
 *   it in the editor turns them into subgraphs.
 * - `UnknownNodeClass`: the server has no such class, and it is not an
 *   editor-only node with a handler.
 * - `WidgetsMismatch`: the node saved `actual` widget values where its class
 *   has `expected`, so they cannot be matched to inputs (the class changed
 *   since the workflow was saved, or a custom node adds widgets). As in the
 *   editor, a save with fewer values is fine when the widgets it lacks have
 *   defaults, and values past the widgets of one of ComfyUI's classes are
 *   skipped. Past those of a custom node's class, only `null`s are, as its
 *   script's display widgets save them.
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
 * **Example** (Explaining a node saved with too few widget values)
 *
 * ```ts import.meta.vitest
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const problem = EditorWorkflow.Problem.cases.WidgetsMismatch.make({
 *   node: "5",
 *   classType: "EmptyLatentImage",
 *   expected: 3,
 *   actual: 2
 * })
 *
 * EditorWorkflow.describeProblem(problem) // => "Node 5 (EmptyLatentImage) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again."
 * ```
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
    return Array.join(
      Array.map(this.problems, (problem) => describeProblem(problem)),
      "\n"
    )
  }
}

const decodeEditor = Schema.decodeUnknownEffect(EditorWorkflow)

/**
 * Reads a workflow in the editor's format.
 *
 * **Example** (Reading a workflow saved with File > Save)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 *
 * editor.nodes.length // => 7
 * editor["last_node_id"] // => 9
 * ```
 *
 * **Example** (Rejecting a workflow in the API format)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const failure = Effect.runSync(Effect.flip(EditorWorkflow.decode(Samples.txt2img)))
 *
 * failure.problems[0]._tag // => "Malformed"
 * ```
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
 * **Example** (Reading the parameter names a workflow declares)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const saved = { ...Samples.txt2imgEditor, extra: { "effect-comfy": { params: { prompt: { input: "Positive.text" } } } } }
 * const editor = Effect.runSync(EditorWorkflow.decode(saved))
 *
 * Effect.runSync(EditorWorkflow.settings(editor)) // => Option.some({ params: { prompt: { input: "Positive.text" } } })
 * ```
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
 * - `Value`: a value for the widget of an input it is linked to (a
 *   PrimitiveNode's). As in the editor, an input it reaches through another
 *   node, such as a Reroute or a subgraph's input, keeps its own widget's
 *   value.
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
 * - `PrimitiveNode`: its value goes into the widgets it is linked to.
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
 * The handlers `toApi` uses for editor-only classes. Provide this reference
 * with `builtinVirtualNodes` plus your own to convert workflows that use
 * another custom node's editor-only class. A handler is used even where the
 * server has a class of the same name: the editor registers its own classes
 * after the server's, and each replaces the server's class of its name.
 *
 * The client reads it once, when its layer is built (for a remote client,
 * the host's layer), so provide it to that layer, not around a call.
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

// The first link of each id, as LiteGraph reads them.
const linksById = (links: ReadonlyArray<Link> | undefined): ReadonlyMap<number, SavedLink> => {
  const byId = new Map<number, SavedLink>()
  for (const link of links ?? []) {
    const [id, saved] = savedLink(link)
    if (!byId.has(id)) {
      byId.set(id, saved)
    }
  }
  return byId
}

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
 * **Example** (Listing the classes of a workflow with a subgraph)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 *
 * EditorWorkflow.classTypes(editor) // => ["LoadImage", "SaveImage", "ImageScaleBy"]
 * ```
 *
 * @since 0.0.0
 * @category conversion
 */
export const classTypes = (editor: EditorWorkflow): ReadonlyArray<string> => {
  const subgraphs = subgraphsOf(editor.definitions)
  return pipe(
    Array.appendAll(
      editor.nodes,
      Array.flatMap(subgraphs, (subgraph) => subgraph.nodes)
    ),
    Array.map((node) => node.type),
    Array.difference(Array.map(subgraphs, (subgraph) => subgraph.id)),
    Array.dedupe
  )
}

// -----------------------------------------------------------------------------
// Loading
// -----------------------------------------------------------------------------

// A node, with the id the editor gives it when it loads the workflow.
interface Loaded {
  readonly id: string
  readonly node: Node
}

/**
 * A subgraph definition as the editor loads it (LiteGraph's
 * `normalizeSubgraphDefinitions`): of the nodes that share an id, only the
 * first, each with the id it keeps, or a new one when its own was taken. Its
 * links keep naming nodes by their saved ids.
 */
interface Definition {
  readonly subgraph: Subgraph
  readonly nodes: ReadonlyArray<Loaded>
  readonly links: ReadonlyMap<number, SavedLink>
}

// The node ids taken so far while the editor loads a workflow, and the last
// one it counted.
interface Taken {
  readonly ids: HashSet.HashSet<string>
  readonly last: number
}

// An id LiteGraph counts toward the last one it gave out (`observeNodeId`):
// a whole number from 0 up.
const Counted = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

// A saved id that LiteGraph counts, written plainly ("12", not "12.0" or "012").
const decodeCountedId = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9][0-9]*)$/)).pipe(
    Schema.decodeTo(Schema.FiniteFromString),
    Schema.decodeTo(Counted)
  )
)

// LiteGraph's `mintSequentialId`: the first id after the last one that is free.
const freeAfter = ({ ids, last }: Taken): number => {
  const next = last + 1
  let id = Number.isSafeInteger(next) && next > 0 ? next : 1
  while (HashSet.has(ids, `${id}`)) {
    id = id === Number.MAX_SAFE_INTEGER ? 1 : id + 1
  }
  return id
}

// One subgraph node, as the editor reads it: it keeps its id when that is
// free, or else gets a new one.
const take = (taken: Taken, node: Node): readonly [Taken, Loaded] => {
  const saved = `${node.id}`
  if (HashSet.has(taken.ids, saved)) {
    const minted = freeAfter(taken)
    return [
      { ids: HashSet.add(taken.ids, `${minted}`), last: minted },
      { id: `${minted}`, node }
    ]
  }
  const last = Option.match(decodeCountedId(saved), {
    onNone: () => taken.last,
    onSome: (id) => Math.max(taken.last, id)
  })
  return [
    { ids: HashSet.add(taken.ids, saved), last },
    { id: saved, node }
  ]
}

const decodeFinite = Schema.decodeUnknownOption(Schema.Finite)
const decodeState = Schema.decodeUnknownOption(Schema.Struct({ lastNodeId: Counted }))

// Where the editor's count of node ids starts: `last_node_id` when the file
// has one, else a version 1 file's `state.lastNodeId`.
const lastNodeId = (editor: EditorWorkflow): number =>
  Predicate.hasProperty(editor, "last_node_id")
    ? Option.getOrElse(decodeFinite(editor["last_node_id"]), () => 0)
    : editor.version === 0.4
      ? 0
      : Option.match(decodeState(editor["state"]), { onNone: () => 0, onSome: (state) => state.lastNodeId })

// The first of the items that share a key, in order: `Array.dedupeWith`
// compares each item with every one kept, too slow for a subgraph of
// thousands of nodes.
const firstOfEach = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<A> => {
  const first = new Map<string, A>()
  for (const item of items) {
    const each = key(item)
    if (!first.has(each)) {
      first.set(each, item)
    }
  }
  return Array.fromIterable(first.values())
}

/**
 * Every subgraph definition, by id, as the editor loads them: the first
 * definition of an id wins, and node ids are made unique across the root
 * graph and all definitions, in the order the file lists them.
 */
const loadDefinitions = (editor: EditorWorkflow): Readonly<Record<string, Definition>> => {
  const root: Taken = {
    ids: HashSet.fromIterable(Array.map(editor.nodes, (node) => `${node.id}`)),
    last: lastNodeId(editor)
  }
  const [, definitions] = Array.mapAccum(
    firstOfEach(subgraphsOf(editor.definitions), (subgraph) => subgraph.id),
    root,
    (taken, subgraph) => {
      const [after, nodes] = Array.mapAccum(
        firstOfEach(subgraph.nodes, (node) => `${node.id}`),
        taken,
        (before, node) => take(before, node)
      )
      return [after, { subgraph, nodes, links: linksById(subgraph.links) }] as const
    }
  )
  return Record.fromIterableBy(definitions, (definition) => definition.subgraph.id)
}

// -----------------------------------------------------------------------------
// The flattened graph
// -----------------------------------------------------------------------------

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
 *   instance input `inputs[k]`, or the instance's widget for it, `promoted[k]`,
 *   when that input is not linked.
 * - `SubgraphOutputs`: the instance's outputs side, whose output `k` passes
 *   on what the definition links to its output `k`.
 */
type Vertex = Data.TaggedEnum<{
  Node: { readonly id: string; readonly node: Node; readonly siblings: Siblings }
  SubgraphInputs: {
    readonly inputs: ReadonlyArray<Option.Option<number>>
    readonly promoted: ReadonlyArray<Option.Option<Promoted>>
  }
  SubgraphOutputs: {}
}>

/**
 * The widget a subgraph instance shows for one of its inputs, which the
 * editor promotes from the first inner widget the input feeds: a node's, or
 * the one a nested instance shows for its own input, and so on down to a
 * node's widget (`from`, the widget `widget` of `node`). Every inner input the
 * subgraph input feeds reads its value, the widgets' and the sockets' alike:
 * the value the instance saved for it, or else the one the nested instance
 * saved, or else the inner widget's (`saved` is the first that was saved).
 */
interface Promoted {
  readonly saved: Option.Option<unknown>
  readonly from: { readonly node: Node; readonly widget: string }
}

const Vertex = Data.taggedEnum<Vertex>()

interface Wire {
  readonly originSlot: number
  readonly targetSlot: number
}

type Flat = Graph.DirectedGraph<Vertex, Wire>

// For each subgraph input, the instance input it reads, by name, as the
// editor matches them. Only when the instance lists exactly one input per
// subgraph input do positions line up, so an input saved under an older name
// is then found by position. An instance can leave out inputs that are only
// widgets, and those read no link.
const instanceInputs = (subgraph: Subgraph, instance: Node): ReadonlyArray<Option.Option<number>> => {
  const saved = instance.inputs ?? []
  const lined = saved.length === (subgraph.inputs ?? []).length
  return Array.map(subgraph.inputs ?? [], (input, slot) =>
    Option.orElse(
      Array.findFirstIndex(saved, (candidate) => candidate.name === input.name),
      () => (lined ? Option.some(slot) : Option.none())
    )
  )
}

const decodeWidgetName = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }))

// Whether an input has a widget: the editor finds it by the name the input
// saves under `widget`.
const hasWidget = (input: InputSlot): boolean =>
  Option.exists(decodeWidgetName(input.widget), ({ name }) => name !== "")

// The widget an instance of `definition` shows for each subgraph input that
// feeds an inner widget (`SubgraphNode._resolveInputWidget`). The instance
// saves one value per such input, in order (`_applyPromotedWidgetValues`).
// `within` lists the definitions the instance is inside, and its own.
const promotions = (
  definitions: Readonly<Record<string, Definition>>,
  { links, nodes, subgraph }: Definition,
  instance: Node,
  within: ReadonlyArray<string>
): ReadonlyArray<Option.Option<Promoted>> => {
  const byId = new Map(Array.map(nodes, ({ node }) => [`${node.id}`, node] as const))
  // The first inner widget each subgraph input feeds, in the order of the links.
  const widgets = new Map<number, Promoted>()
  for (const link of links.values()) {
    const node = link.origin === SUBGRAPH_INPUT ? byId.get(link.target) : undefined
    if (node !== undefined && !widgets.has(link.originSlot)) {
      const widget = widgetBehind(definitions, node, link.targetSlot, within)
      if (Option.isSome(widget)) {
        widgets.set(link.originSlot, widget.value)
      }
    }
  }
  const values = isList(instance.widgets_values) ? instance.widgets_values : []
  const [, promoted] = Array.mapAccum(subgraph.inputs ?? [], 0, (index, _, slot) => {
    const widget = widgets.get(slot)
    return widget === undefined
      ? ([index, Option.none<Promoted>()] as const)
      : ([
          index + 1,
          Option.some({ saved: Option.orElse(Array.get(values, index), () => widget.saved), from: widget.from })
        ] as const)
  })
  return promoted
}

// The widget behind input `slot` of `node`: its own, or the one a nested
// instance shows for that input. A subgraph that contains itself shows none.
const widgetBehind = (
  definitions: Readonly<Record<string, Definition>>,
  node: Node,
  slot: number,
  within: ReadonlyArray<string>
): Option.Option<Promoted> => {
  const nested = Option.getOrUndefined(Record.get(definitions, node.type))
  if (nested === undefined) {
    return Option.map(
      Option.flatMap(Array.get(node.inputs ?? [], slot), (input) => decodeWidgetName(input.widget)),
      ({ name }): Promoted => ({ saved: Option.none(), from: { node, widget: name } })
    )
  }
  if (Array.contains(within, nested.subgraph.id)) {
    return Option.none()
  }
  const shown = promotions(definitions, nested, node, [...within, nested.subgraph.id])
  return Option.flatMap(
    Array.findFirstIndex(instanceInputs(nested.subgraph, node), (input) => Option.contains(input, slot)),
    (each) => Option.flatten(Array.get(shown, each))
  )
}

// The instance's widget for each subgraph input that feeds an inner widget,
// when the instance input it reads is not linked: a linked one reads the link.
const promotedWidgets = (
  definitions: Readonly<Record<string, Definition>>,
  definition: Definition,
  instance: Node,
  inputs: ReadonlyArray<Option.Option<number>>,
  within: ReadonlyArray<string>
): ReadonlyArray<Option.Option<Promoted>> =>
  Array.map(promotions(definitions, definition, instance, within), (widget, slot) =>
    Option.exists(Option.flatten(Array.get(inputs, slot)), (input) =>
      Option.exists(Array.get(instance.inputs ?? [], input), (each) => Predicate.isNotNullish(each.link))
    )
      ? Option.none()
      : widget
  )

// A subgraph instance's inputs and outputs sides.
interface Boundary {
  readonly inputs: Graph.NodeIndex
  readonly outputs: Graph.NodeIndex
}

// One graph to add: the root, or a subgraph instance's definition at `path`.
interface Scope {
  readonly nodes: ReadonlyArray<Loaded>
  readonly links: ReadonlyMap<number, SavedLink>
  readonly path: ReadonlyArray<string>
  // The instance's sides; none for the root.
  readonly boundary: Boundary | undefined
  // The definitions this scope is inside, outermost first.
  readonly within: ReadonlyArray<string>
}

/**
 * Adds one graph's nodes and, in place of each subgraph instance, its
 * definition's nodes, with the links between them, keeping the editor's
 * node order. Muted and bypassed nodes stay in, so the links through them
 * can be followed as the editor does. Returns a problem for each subgraph
 * that contains itself, which is not expanded.
 */
const addScope = (
  graph: Graph.MutableDirectedGraph<Vertex, Wire>,
  definitions: Readonly<Record<string, Definition>>,
  { boundary, links, nodes, path, within }: Scope
): ReadonlyArray<Problem> => {
  // Where an edge from a node of this graph starts, and where one into it
  // ends. A muted or bypassed instance nested in a subgraph also passes
  // its inputs to the nodes inside it, in `alsoInto`.
  const sources = new Map<string, Graph.NodeIndex>()
  const targets = new Map<string, Graph.NodeIndex>()
  const alsoInto = new Map<string, Graph.NodeIndex>()
  const siblings: Siblings = { nodes: Array.map(nodes, ({ node }) => node), vertices: targets }
  const problems: Array<Problem> = []
  if (boundary !== undefined) {
    sources.set(SUBGRAPH_INPUT, boundary.inputs)
  }
  for (const { id, node } of nodes) {
    const saved = `${node.id}`
    const at = [...path, id]
    const off = node.mode === MUTED || node.mode === BYPASSED
    // `Record.get` reads own keys only, so a node of class "toString" is no instance.
    const definition = Option.getOrUndefined(Record.get(definitions, node.type))
    if (definition !== undefined && Array.contains(within, definition.subgraph.id)) {
      problems.push(
        Problem.cases.Malformed.make({
          message: `subgraph ${definition.subgraph.name ?? definition.subgraph.id} contains itself (node ${Array.join(at, ":")})`
        })
      )
    } else if (definition !== undefined && (boundary !== undefined || !off)) {
      const inputs = instanceInputs(definition.subgraph, node)
      const inside = [...within, definition.subgraph.id]
      const inner: Boundary = {
        inputs: Graph.addNode(
          graph,
          Vertex.SubgraphInputs({
            inputs,
            promoted: promotedWidgets(definitions, definition, node, inputs, inside)
          })
        ),
        outputs: Graph.addNode(graph, Vertex.SubgraphOutputs())
      }
      problems.push(
        ...addScope(graph, definitions, {
          nodes: definition.nodes,
          links: definition.links,
          path: at,
          boundary: inner,
          within: inside
        })
      )
      if (!off) {
        targets.set(saved, inner.inputs)
        sources.set(saved, inner.outputs)
        continue
      }
      alsoInto.set(saved, inner.inputs)
    }
    const vertex = Graph.addNode(graph, Vertex.Node({ id: Array.join(at, ":"), node, siblings }))
    targets.set(saved, vertex)
    sources.set(saved, vertex)
  }
  // Every vertex of this graph exists now, so a link can name any of them.
  const wire = (origin: string, originSlot: number, target: Graph.NodeIndex, targetSlot: number): void => {
    const source = sources.get(origin)
    if (source !== undefined) {
      Graph.addEdge(graph, source, target, { originSlot, targetSlot })
    }
  }
  // A node's input follows the link it names; a link that names no input,
  // as editors leave behind, is not followed.
  for (const { node } of nodes) {
    const ends = [targets.get(`${node.id}`), alsoInto.get(`${node.id}`)]
    for (const [targetSlot, input] of (node.inputs ?? []).entries()) {
      const link = Predicate.isNotNullish(input.link) ? links.get(input.link) : undefined
      for (const target of ends) {
        if (target !== undefined && link !== undefined) {
          wire(link.origin, link.originSlot, target, targetSlot)
        }
      }
    }
  }
  if (boundary !== undefined) {
    for (const link of links.values()) {
      if (link.target === SUBGRAPH_OUTPUT) {
        wire(link.origin, link.originSlot, boundary.outputs, link.targetSlot)
      }
    }
  }
  return problems
}

const orProblems = <A>(
  value: A,
  problems: ReadonlyArray<Problem>
): Result.Result<A, Array.NonEmptyReadonlyArray<Problem>> =>
  Array.isReadonlyArrayNonEmpty(problems) ? Result.fail(problems) : Result.succeed(value)

/**
 * Reads the root graph and, in place of each subgraph instance, its
 * definition's nodes, into one Effect `Graph`. A subgraph that contains
 * itself fails it.
 */
const flatten = (
  editor: EditorWorkflow,
  definitions: Readonly<Record<string, Definition>>
): Result.Result<Flat, Array.NonEmptyReadonlyArray<Problem>> => {
  const graph = Graph.beginMutation(Graph.directed<Vertex, Wire>())
  const problems = addScope(graph, definitions, {
    nodes: Array.map(editor.nodes, (node) => ({ id: `${node.id}`, node })),
    links: linksById(editor.links),
    path: [],
    boundary: undefined,
    within: []
  })
  return orProblems(Graph.endMutation(graph), problems)
}

// -----------------------------------------------------------------------------
// Following links
// -----------------------------------------------------------------------------

// Where an input's value comes from: an output, a value an editor-only node
// gives the widget it feeds, a subgraph instance's widget value, nothing, or
// a link that cannot be followed.
type Source = Data.TaggedEnum<{
  Output: { readonly node: string; readonly slot: number }
  Value: { readonly value: unknown }
  Promoted: { readonly value: unknown }
  Nothing: {}
  Failed: { readonly reason: string }
}>

const Source = Data.taggedEnum<Source>()

const noSource: Source = Source.Nothing()

interface Conversion {
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly virtual: Readonly<Record<string, VirtualNode>>
  readonly graph: Flat
  // The edge into each input of each vertex (`feedsOf`).
  readonly feeds: ReadonlyMap<Graph.NodeIndex, ReadonlyMap<number, Graph.Edge<Wire>>>
}

// The edge into each input of each vertex, by vertex and input: the first of
// the graph's edges into it, read once rather than for each input.
const feedsOf = (graph: Flat): Conversion["feeds"] => {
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
  const same = Array.get(inputs, slot)
  if (isAny(type)) {
    return Option.orElse(Option.as(same, slot), () => Option.as(Array.head(inputs), 0))
  }
  const output = typeName(Option.getOrUndefined(Option.map(Array.get(node.outputs ?? [], slot), (each) => each.type)))
  const fitsBoth = (input: InputSlot) => fits(typeName(input.type), output) && fits(typeName(input.type), type)
  return Option.as(
    Option.filter(same, (input) => fitsBoth(input)),
    slot
  ).pipe(
    Option.orElse(() => Array.findFirstIndex(inputs, (input) => typeName(input.type) === type)),
    Option.orElse(() => Array.findFirstIndex(inputs, (input) => fitsBoth(input)))
  )
}

// What feeds input `slot` of `vertex`, for an input of type `type`. `seen`
// holds the outputs already followed: meeting one again means the links loop.
const feeding = (conversion: Conversion, vertex: Graph.NodeIndex, slot: number, type: string, seen: Followed): Source =>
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
        SubgraphInputs: ({ inputs, promoted }) => {
          const fed = Option.match(Option.flatten(Array.get(inputs, slot)), {
            onNone: () => noSource,
            onSome: (input) => feeding(conversion, vertex, input, type, next)
          })
          return Source.$is("Nothing")(fed)
            ? Option.match(
                Option.flatMap(Option.flatten(Array.get(promoted, slot)), (widget) =>
                  promotedValue(conversion, widget)
                ),
                {
                  onNone: () => fed,
                  onSome: (value) => Source.Promoted({ value })
                }
              )
            : fed
        },
        Node: (node) => followingNode(conversion, vertex, node, slot, type, next)
      })
  })
}

// A subgraph instance's widget value: the one it saved, or else the value of
// the inner widget it shows, which that widget's node saved or defaults to.
const promotedValue = (conversion: Conversion, { from, saved }: Promoted): Option.Option<unknown> =>
  Option.orElse(saved, () =>
    Option.flatMap(Record.get(conversion.specs, from.node.type), (spec) =>
      Option.flatMap(Result.getSuccess(widgetValues(from.node, `${from.node.id}`, spec)), (widgets) =>
        valueOf(widgets, from.widget)
      )
    )
  )

// Whether the editor reads `node` as if it were active, whatever its mode: a
// PrimitiveNode has put its value into the widgets it is linked to before the
// editor reads any link (`applyToGraph`, ComfyUI_frontend 1.59.6), and
// KJNodes' GetNode reports a bypassed one as active while the editor queues
// (`get mode` in its setgetnodes.js), since it has no input to pass on.
const readsAsActive = (node: Node): boolean =>
  node.type === "PrimitiveNode" || (node.type === "GetNode" && node.mode === BYPASSED)

const followingNode = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  { id, node, siblings }: Data.TaggedEnum.Value<Vertex, "Node">,
  slot: number,
  type: string,
  seen: Followed
): Source => {
  const active = readsAsActive(node)
  if (node.mode === MUTED && !active) {
    return noSource
  }
  if (node.mode === BYPASSED && !active) {
    return Option.match(bypassInput(node, slot, type), {
      onNone: () => noSource,
      onSome: (input) => feeding(conversion, vertex, input, type, seen)
    })
  }
  // A handler comes before the server's class of the same name, as in
  // `convertGraph`: the editor registers its own classes after the server's,
  // and each replaces the server's class of its name.
  return Option.match(Record.get(conversion.virtual, node.type), {
    // A node of a class the server does not have is reported as unknown.
    onNone: () => (Record.has(conversion.specs, node.type) ? Source.Output({ node: id, slot }) : noSource),
    onSome: (handler) =>
      Resolution.match(handler(node, slot, siblings.nodes), {
        Follow: (follow) =>
          Option.match(Option.fromUndefinedOr(siblings.vertices.get(`${follow.node}`)), {
            onNone: () => noSource,
            onSome: (target) => feeding(conversion, target, follow.input, type, seen)
          }),
        // The editor puts the value into the widgets the node is linked to
        // (`applyFirstWidgetValueToGraph`, ComfyUI_frontend 1.59.6), and
        // nowhere else: an input it reaches through another node, such as a
        // Reroute or a subgraph's input, keeps its own widget's value. `seen`
        // holds this node's output alone when it is linked to the input.
        Value: ({ value }) => (HashSet.size(seen) === 1 ? Source.Value({ value }) : noSource),
        Nothing: () => noSource,
        Unresolved: ({ reason }) => Source.Failed({ reason })
      })
  })
}

// -----------------------------------------------------------------------------
// Widgets
// -----------------------------------------------------------------------------

// A widget's value, with the input it belongs to: one of the class's own
// inputs, or one that an option of a DynamicCombo or an editor extension adds.
type Widget = readonly [NodeSpec.InputSlot, unknown]

// What a widget sends when the editor queues the workflow.
type Sends = Data.TaggedEnum<{
  // The value it holds: the one saved for it, or else its default.
  Held: {}
  // A value of its own, whatever the node saved.
  Fixed: { readonly value: unknown }
  // A value its extension works out when the editor queues, from the inputs
  // the node sends (a linked one as `[node, slot]`) and its other widgets.
  Computed: {
    readonly value: (sent: Readonly<Record<string, unknown>>, widgets: ReadonlyArray<Widget>) => unknown
  }
  // Nothing: it only shows something, or it is a button.
  Nothing: {}
  // A value the editor makes when it queues, which only it can.
  QueueTime: { readonly reason: string }
}>

const Sends = Data.taggedEnum<Sends>()

// The widgets the editor draws for an input: the values they save (the
// input's own first, for widgets that send what they hold) and what they send.
interface Drawn {
  readonly saves: number
  readonly sends: Sends
}

const held = (saves: number): Drawn => ({ saves, sends: Sends.Held() })
const unsent = (saves: number): Drawn => ({ saves, sends: Sends.Nothing() })
const fixed = (saves: number, value: unknown): Drawn => ({ saves, sends: Sends.Fixed({ value }) })
const atQueue = (saves: number, reason: string): Drawn => ({ saves, sends: Sends.QueueTime({ reason }) })

// A 3D view: its own value is always empty. For a viewer, the editor sends
// its camera instead, which ComfyUI's 3D preview and save nodes do without:
// they start from a view of their own.
const view3d = fixed(1, "")

// The widgets the editor draws for types of its own (ComfyUI_frontend
// 1.59.6), by type. The value types' widgets are `valueWidget`'s.
const editorWidgets: Readonly<Record<string, Drawn>> = {
  COLOR: held(1),
  COLORS: held(1),
  BOUNDING_BOXES: held(1),
  CURVE: held(1),
  COMPOSITOR: held(1),
  VIDEO_EDIT: held(1),
  PAINTER: held(1),
  RANGE: held(1),
  TEXTAREA: held(1),
  MARKDOWN: held(1),
  CHART: held(1),
  GALLERIA: held(1),
  LIGHT_INFO_PREVIEW: held(1),
  COMFY_BRANCH_SELECTOR: held(1),
  COMFY_BRANCH_INPUT_NAMES: held(1),
  // The box, then its x, y, width and height fields, saved but not sent.
  BOUNDING_BOX: held(5),
  // Filled in only when the node runs.
  IMAGECOMPARE: fixed(0, ["", ""]),
  RESOLUTION_PREVIEW: unsent(0),
  CAMERA_INFO_STATE: unsent(0),
  AUDIO_UI: unsent(0),
  CAMERA_ANGLE_VIEW: unsent(1),
  // How many rows a DynamicGroup holds, followed by the rows' fields
  // (`NodeSpec.optionInputs`).
  COMFY_DYNAMICGROUP_V3: unsent(1),
  // The upload buttons of Comfy.UploadImage and Comfy.UploadAudio.
  IMAGEUPLOAD: unsent(1),
  AUDIOUPLOAD: unsent(1),
  PREVIEW_3D: view3d,
  LOAD_3D: view3d,
  LOAD_3D_ADVANCED: view3d,
  WEBCAM: atQueue(
    1,
    "the editor takes a picture with the webcam for this when it queues; load one with LoadImage instead"
  ),
  // The recording, then its record button. A recording is never saved, so
  // the editor sends no file name, which ComfyUI fails on only if the node
  // runs.
  AUDIO_RECORD: fixed(2, "")
}

const valueOf = (widgets: ReadonlyArray<Widget>, name: string): Option.Option<unknown> =>
  Option.map(
    Array.findFirst(widgets, ([slot]) => slot.name === name),
    ([, value]) => value
  )

// CustomCombo's options (`customWidgets.ts`): `option1`, `option2`, ...
const comboOption = (index: number): NodeSpec.InputSlot => ({
  name: EditorInputs.customComboOption(index),
  required: false,
  forceInput: false,
  spec: NodeSpec.InputSpec.cases.String.make({ multiline: false, dynamicPrompts: false })
})

// CustomCombo's index: where its choice is among its options, or -1. A
// choice fed by a link counts as the value its widget holds.
const comboIndex = (sent: Readonly<Record<string, unknown>>, widgets: ReadonlyArray<Widget>): number =>
  Option.match(
    Option.orElse(
      Option.filter(Record.get(sent, "choice"), (choice) => !Array.isArray(choice)),
      () => valueOf(widgets, "choice")
    ),
    {
      onNone: () => -1,
      onSome: (choice) =>
        Option.getOrElse(
          Array.findFirstIndex(
            Array.filter(widgets, ([slot]) => EditorInputs.isCustomComboOption(slot.name)),
            ([, option]) => option === choice
          ),
          () => -1
        )
    }
  )

// What the editor's own extensions draw for inputs of some of ComfyUI's
// classes, in place of their type's widget. An input a class lacks is added
// after its inputs, as `input_order` does not list it. The inputs are
// `EditorInputs.classWidgets`', which `Template.make` takes for the same
// reason: a widget missing from either does not compile.
const classWidgets: {
  readonly [Class in keyof typeof EditorInputs.classWidgets]: Readonly<
    Record<(typeof EditorInputs.classWidgets)[Class][number], Drawn>
  >
} = {
  // Load3D's viewer: its upload, extra resources and clear buttons, then the
  // scene, which the editor renders and uploads when it queues (load3d.ts).
  Load3D: {
    image: atQueue(4, "the editor renders the scene in its 3D viewer for this when it queues, which only it can do")
  },
  // A 3D preview (load3dLazy.ts).
  Preview3D: { image: view3d },
  SaveGLB: { image: view3d },
  // Followed by its options, `comboOptions`.
  CustomCombo: { index: { saves: 1, sends: Sends.Computed({ value: (sent, widgets) => comboIndex(sent, widgets) }) } }
}

const widgetsByClass: Readonly<Record<string, Readonly<Record<string, Drawn>>>> = classWidgets

// The type a spec names.
const specType = (spec: NodeSpec.InputSpec): string =>
  NodeSpec.InputSpec.match(spec, {
    Link: ({ types }) => Array.join(types, ","),
    Int: () => "INT",
    Float: () => "FLOAT",
    String: () => "STRING",
    Boolean: () => "BOOLEAN",
    Combo: () => "COMBO",
    DynamicCombo: () => "COMFY_DYNAMICCOMBO_V3",
    DynamicGroup: () => "COMFY_DYNAMICGROUP_V3",
    Autogrow: () => "COMFY_AUTOGROW_V3",
    Dynamic: ({ type }) => type,
    Opaque: ({ type }) => type
  })

// A value type's widget saves its value, then its "control after generate"
// choice, and a choice list's filter after that.
const valueWidget = (spec: NodeSpec.InputSpec): Drawn =>
  NodeSpec.InputSpec.match(spec, {
    Int: ({ control }) => held(control ? 2 : 1),
    Float: ({ control }) => held(control ? 2 : 1),
    Combo: ({ control }) => held(control ? 3 : 1),
    String: () => held(1),
    Boolean: () => held(1),
    Link: () => held(1),
    DynamicCombo: () => held(1),
    DynamicGroup: () => held(1),
    Autogrow: () => held(1),
    Dynamic: () => held(1),
    Opaque: () => held(1)
  })

// The widgets the editor draws for an input, by the type it looks them up by:
// the one `widgetType` names, or else the input's own. A widget type the
// converter does not know, such as a custom node's, is taken to save its
// value and send it, as is one ComfyUI draws without a socket. Any other
// input is a socket only.
const drawnAs = (slot: NodeSpec.InputSlot): Option.Option<Drawn> => {
  if (slot.forceInput) {
    return Option.none()
  }
  const own = specType(slot.spec)
  const type = slot.widgetType ?? own
  return Option.orElse(Record.get(editorWidgets, type), () => {
    if (type === own && NodeSpec.takesValue(slot.spec)) {
      return Option.some(valueWidget(slot.spec))
    }
    return type !== own || slot.socketless === true ? Option.some(held(1)) : Option.none()
  })
}

// How the editor draws the inputs of a class, with its own extensions'
// widgets for some of them.
const drawnIn = (spec: NodeSpec.NodeSpec): ((slot: NodeSpec.InputSlot) => Option.Option<Drawn>) => {
  const patched = Option.getOrElse(
    Record.get(widgetsByClass, spec.classType),
    (): Readonly<Record<string, Drawn>> => ({})
  )
  return (slot) => Option.orElse(Record.get(patched, slot.name), () => drawnAs(slot))
}

// The editor adds an `upload` button to a class with a required choice list
// that uploads an image or a video (Comfy.UploadImage), or a required `audio`
// that uploads audio (Comfy.UploadAudio). A 3D model's buttons are Load3D's
// own.
const addsUploadButton = (slot: NodeSpec.InputSlot): boolean =>
  slot.required &&
  NodeSpec.InputSpec.guards.Combo(slot.spec) &&
  (slot.spec.upload === "image" ||
    slot.spec.upload === "video" ||
    (slot.spec.upload === "audio" && slot.name === "audio"))

// The widgets the editor adds after the inputs of a class, which `input_order`
// does not list: a 3D preview, and an upload button.
const addedWidgets = (spec: NodeSpec.NodeSpec): ReadonlyArray<readonly [name: string, drawn: Drawn]> => [
  ...Array.filter(
    Record.toEntries(Option.getOrElse(Record.get(widgetsByClass, spec.classType), () => ({}))),
    ([name]) => !Array.some(spec.inputs, (slot) => slot.name === name)
  ),
  ...(!Array.some(spec.inputs, (slot) => slot.name === "upload") &&
  Array.some(spec.inputs, (slot) => addsUploadButton(slot))
    ? [["upload", unsent(1)] as const]
    : [])
]

// The input each saved widget value belongs to, or none for the entries the
// prompt never sees, such as a seed's control or a button.
type Entry = Option.Option<NodeSpec.InputSlot>

// `count` entries the prompt never sees.
const unused = (count: number): ReadonlyArray<Entry> => (count > 0 ? Array.replicate(Option.none(), count) : [])

// What the editor starts a widget at: its default, or else the first choice,
// the minimum, or the type's empty value. The editor's own widget for a
// type of its own starts at the default ComfyUI gives it.
const widgetDefault = (slot: NodeSpec.InputSlot): Option.Option<unknown> =>
  NodeSpec.InputSpec.match(slot.spec, {
    Int: ({ default: value, min }) => Option.some(value ?? min ?? 0),
    Float: ({ default: value, min }) => Option.some(value ?? min ?? 0),
    String: ({ default: value }) => Option.some(value ?? ""),
    Boolean: ({ default: value }) => Option.some(value ?? false),
    // A MultiCombo starts with nothing chosen, whatever its default.
    Combo: ({ default: value, multiselect, options }) =>
      multiselect === true ? Option.some([]) : Option.fromNullishOr(value ?? options[0]),
    DynamicCombo: ({ options }) => Option.map(Array.head(options), (option) => option.key),
    DynamicGroup: ({ min }) => Option.some(min),
    Autogrow: () => Option.none(),
    Dynamic: () => Option.none(),
    Link: ({ default: value }) => Option.fromUndefinedOr(value),
    Opaque: () => Option.none()
  })

type Saved = Data.TaggedEnum<{
  ByPosition: { readonly values: ReadonlyArray<unknown> }
  ByName: { readonly values: Readonly<Record<string, unknown>> }
}>

const Saved = Data.taggedEnum<Saved>()

// The value saved for the widget `name` at position `index`.
const savedValue = (saved: Saved, index: number, name: string): Option.Option<unknown> =>
  Saved.$match(saved, {
    ByPosition: ({ values }) => Array.get(values, index),
    ByName: ({ values }) => Record.get(values, name)
  })

// The value the widget of input `slot`, at position `index`, starts at: the
// one saved for it, or else its default.
const valueAt = (saved: Saved, index: number, slot: NodeSpec.InputSlot): Option.Option<unknown> =>
  Option.orElse(savedValue(saved, index, slot.name), () => widgetDefault(slot))

// The entries the editor saves for the widgets of `slots`, from position
// `start`. A DynamicCombo's value is followed by the widgets of the option it
// holds, named under it (`format.codec`), and a DynamicGroup's count by those
// of its rows (`loras.0.strength`), so the layout depends on the values.
const widgetEntries = (
  drawn: (slot: NodeSpec.InputSlot) => Option.Option<Drawn>,
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  saved: Saved,
  start: number
): ReadonlyArray<Entry> => {
  const [, entries] = Array.mapAccum(slots, start, (at, slot) => {
    const own = Option.match(drawn(slot), {
      onNone: () => [],
      onSome: ({ saves, sends }): ReadonlyArray<Entry> =>
        Sends.$is("Held")(sends) ? [Option.some(slot), ...unused(saves - 1)] : unused(saves)
    })
    const chosen = Array.isReadonlyArrayNonEmpty(own)
      ? Option.match(valueAt(saved, at, slot), {
          onNone: () => [],
          onSome: (value) => NodeSpec.optionInputs(slot, value)
        })
      : []
    const all = [...own, ...widgetEntries(drawn, chosen, saved, at + own.length)]
    return [at + all.length, all] as const
  })
  return Array.flatten(entries)
}

// The options of a CustomCombo, saved from position `start` on. As the editor
// loads the node, its extension adds an option each time the last one is
// given a value, so they run to the first empty one, or else end with a new
// empty one.
const comboOptions = (saved: Saved, start: number): ReadonlyArray<Entry> => {
  let count = 0
  while (
    Option.exists(savedValue(saved, start + count, comboOption(count).name), (value) => Predicate.isTruthy(value))
  ) {
    count++
  }
  return Array.makeBy(count + 1, (index) => Option.some(comboOption(index)))
}

// The entries the editor saves for a node: its inputs' widgets, then those it
// adds after them.
const widgetLayout = (spec: NodeSpec.NodeSpec, saved: Saved): ReadonlyArray<Entry> => {
  const entries = [
    ...widgetEntries(drawnIn(spec), spec.inputs, saved, 0),
    ...Array.flatMap(addedWidgets(spec), ([, { saves }]) => unused(saves))
  ]
  return spec.classType === "CustomCombo" ? [...entries, ...comboOptions(saved, entries.length)] : entries
}

// Each widget of the layout with the value it starts at, or none when it has
// neither a saved value nor a default.
const widgetsOf = (layout: ReadonlyArray<Entry>, saved: Saved): ReadonlyArray<Option.Option<Widget>> =>
  Array.getSomes(
    Array.map(layout, (entry, index) =>
      Option.map(entry, (slot) => Option.map(valueAt(saved, index, slot), (value): Widget => [slot, value]))
    )
  )

// The widgets of a save by name. One it has no value for starts at its
// default, or is left out when it has none.
const byName = (spec: NodeSpec.NodeSpec, values: Readonly<Record<string, unknown>>): ReadonlyArray<Widget> => {
  const saved = Saved.ByName({ values })
  return Array.getSomes(widgetsOf(widgetLayout(spec, saved), saved))
}

// The values of an object that holds a list: an entry for each index below its
// `length`, and nothing else. One keyed by widget name can have a `length`
// too, a video's frame count, and a count it does not hold values for is
// not read, so it allocates nothing.
const listLike = (values: Readonly<Record<string, unknown>>): Option.Option<ReadonlyArray<unknown>> => {
  const count = Record.size(values) - 1
  if (!Option.exists(Record.get(values, "length"), (length) => length === count)) {
    return Option.none()
  }
  return count === 0 ? Option.some([]) : Option.all(Array.makeBy(count, (index) => Record.get(values, `${index}`)))
}

// The saved values in order, or else the object that keys them by widget
// name, as VideoHelperSuite's nodes save theirs.
const positional = (
  values: Node["widgets_values"]
): Result.Result<ReadonlyArray<unknown>, Readonly<Record<string, unknown>>> => {
  if (values === undefined) {
    return Result.succeed([])
  }
  if (isList(values)) {
    return Result.succeed(values)
  }
  return Option.match(listLike(values), {
    onNone: () => Result.fail(values),
    onSome: (list) => Result.succeed(list)
  })
}

// A class ComfyUI ships, whose widgets the editor draws itself: those of a
// custom node's class can come from the custom node's own script.
const shipsWithComfyUI = (spec: NodeSpec.NodeSpec) =>
  spec.module === "nodes" || String.startsWith(spec.module, "comfy_")

// The editor assigns saved values to widgets by position, so a widget the
// save has no value for, such as an input the class gained since, starts at
// its default; and it skips saved values past its widgets, such as those of
// widgets an older editor drew. For a custom node's class, those are only
// taken as the editor's own when empty (`null`), as for a display widget its
// script adds: one that holds a value is a widget the converter does not
// know, which can come before others and move their values.
// The names it saves beside them are used only when the positions do not fit
// the class: where the two disagree, the editor queues the positional value.
const widgetValues = (node: Node, id: string, spec: NodeSpec.NodeSpec): Result.Result<ReadonlyArray<Widget>, Problem> =>
  Result.match(positional(node.widgets_values), {
    onFailure: (keyed) => Result.succeed(byName(spec, node.widgets_values_named ?? keyed)),
    onSuccess: (values) => {
      const saved = Saved.ByPosition({ values })
      const layout = widgetLayout(spec, saved)
      const widgets = Option.all(widgetsOf(layout, saved))
      const past = Array.drop(values, layout.length)
      if (Option.isSome(widgets) && (shipsWithComfyUI(spec) || Array.every(past, (value) => value === null))) {
        return Result.succeed(widgets.value)
      }
      return node.widgets_values_named === undefined
        ? Result.fail(
            Problem.cases.WidgetsMismatch.make({
              node: id,
              classType: spec.classType,
              expected: layout.length,
              actual: values.length
            })
          )
        : Result.succeed(byName(spec, node.widgets_values_named))
    }
  })

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

// A list would read as a link; ComfyUI unwraps `__value__`.
const wrapList = (value: unknown): unknown => (Array.isArray(value) ? { __value__: value } : value)

const comments = /\/\*[\s\S]*?\*\/|\/\/.*/g
const escapes = /\\([{}|])/g

// Expands every `{...}` in `text` (already without comments), keeping escapes
// intact so the outer call unescapes them once.
const expandPrompt = (text: string): Option.Option<string> => {
  const chars = String.split(text, "")
  let at = 0
  // The next character; past the end, the editor reads "undefined", as it
  // does for the character after a backslash at the end.
  const next = (): string => Option.getOrElse(Array.get(chars, at++), () => "undefined")
  // The text of a `{...}`, read from after its `{`.
  const block = (): Option.Option<string> => {
    const options: Array<string> = []
    let option = ""
    let depth = 0
    while (at < chars.length) {
      const char = next()
      if (char === "\\") {
        option += `\\${next()}`
        continue
      }
      if (char === "}" && depth === 0) {
        break
      }
      if (char === "|" && depth === 0) {
        options.push(option)
        option = ""
        continue
      }
      if (char === "{") {
        depth++
      } else if (char === "}") {
        depth--
      }
      option += char
    }
    // The editor picks an option at random, so the text is known only when
    // every option gives the same one.
    return Option.flatMap(
      Option.all(Array.map(Array.append(options, option), (each) => expandPrompt(each))),
      (texts) => {
        const distinct = Array.dedupe(texts)
        return distinct.length === 1 ? Array.head(distinct) : Option.none()
      }
    )
  }
  let result = ""
  while (at < chars.length) {
    const char = next()
    if (char === "{") {
      const chosen = block()
      if (Option.isNone(chosen)) {
        return chosen
      }
      result += chosen.value
    } else {
      result += char === "\\" ? `\\${next()}` : char
    }
  }
  return Option.some(result)
}

// The text the editor sends for a dynamic prompt (`processDynamicPrompt` in
// ComfyUI_frontend 1.59.6): without its comments, each `{...}` replaced by its
// option, and `\{`, `\}` and `\|` unescaped once at the end. None when the
// options of a `{a|b}` give different texts, as the editor picks one of them
// at random.
const dynamicPrompt = (input: string): Option.Option<string> =>
  Option.map(expandPrompt(String.replace(input, comments, "")), (text) => String.replace(text, escapes, "$1"))

// The classes whose `filename_prefix` the editor fills patterns in when it
// queues (`saveImageExtraOutput.ts`).
const fillsPrefix: ReadonlyArray<string> = [
  "SaveImage",
  "SaveImageAdvanced",
  "SaveSVGNode",
  "SaveVideo",
  "SaveAnimatedWEBP",
  "SaveWEBM",
  "SaveAudio",
  "SaveAudioMP3",
  "SaveAudioOpus",
  "SaveAudioAdvanced",
  "SaveGLB",
  "Save3DAdvanced",
  "SaveGaussianSplat",
  "SavePointCloud",
  "SaveAnimatedPNG",
  "CLIPSave",
  "VAESave",
  "ModelSave",
  "LoraSave",
  "SaveLatent"
]

const patterns = /%([^%]+)%/g

// A pattern of this prefix that the editor fills in when it queues
// (`applyTextReplacements`): `%date:…%` takes the time, and `%Node.widget%`
// the value of a widget of the node of that title or search-and-replace name.
// It leaves any other, such as `%year%` or `%width%`, for ComfyUI to fill in.
// Whether a node goes by the name is not checked, since the editor gives
// nodes titles that the workflow does not save.
const prefixPattern = (prefix: string): Option.Option<string> =>
  Array.findFirst(Array.fromIterable(String.matchAll(prefix, patterns)), ([, text = ""]) => {
    if (String.startsWith(text, "date:")) {
      return Option.some("%date:…%")
    }
    return String.split(text, ".").length === 2 ? Option.some("%Node.widget%") : Option.none()
  })

// What the editor sends for a value of input `slot` of a node of class
// `classType`, which it rewrites for some inputs when it queues, or why only
// the editor can make it.
const queued = (classType: string, slot: NodeSpec.InputSlot, value: unknown): Result.Result<unknown, string> => {
  if (!Predicate.isString(value)) {
    return Result.succeed(value)
  }
  if (NodeSpec.InputSpec.guards.String(slot.spec) && slot.spec.dynamicPrompts) {
    return Result.fromOption(
      dynamicPrompt(value),
      () => "the editor picks one option of each {a|b} at random here when it queues; write the text it should send"
    )
  }
  if (slot.name === "filename_prefix" && Array.contains(fillsPrefix, classType)) {
    return Option.match(prefixPattern(value), {
      onNone: () => Result.succeed(value),
      onSome: (pattern) =>
        Result.fail(`the editor fills in ${pattern} patterns here when it queues; write the prefix it should send`)
    })
  }
  return Result.succeed(value)
}

// -----------------------------------------------------------------------------
// Converting
// -----------------------------------------------------------------------------

type ApiInput = readonly [name: string, value: unknown]

const slotType = (input: InputSlot, slot: NodeSpec.InputSlot): string =>
  Predicate.isString(input.type) ? input.type : specType(slot.spec)

// One real node, with its inputs resolved.
const convertNode = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  { id, node }: Data.TaggedEnum.Value<Vertex, "Node">,
  spec: NodeSpec.NodeSpec
): Result.Result<readonly [string, ApiNode], Array.NonEmptyReadonlyArray<Problem>> => {
  const widgets = widgetValues(node, id, spec)
  const saved = Result.getOrElse(widgets, (): ReadonlyArray<Widget> => [])
  const savedByName = Record.fromEntries(Array.map(saved, ([slot, raw]) => [slot.name, raw] as const))
  const drawn = drawnIn(spec)
  const added = addedWidgets(spec)
  const declaredNames = new Set([...Array.map(spec.inputs, (slot) => slot.name), ...Array.map(added, ([name]) => name)])
  const editorInputs = node.inputs ?? []
  // The first input of each name, which is the one the editor finds by it.
  const inputsByName = new Map<string, readonly [input: InputSlot, index: number]>()
  for (const [index, input] of editorInputs.entries()) {
    if (!inputsByName.has(input.name)) {
      inputsByName.set(input.name, [input, index])
    }
  }
  // What feeds `input`. A PrimitiveNode's value goes into the input's widget,
  // so an input with none, a socket, takes nothing from it.
  const feedingInput = (input: InputSlot, index: number, type: string): Source => {
    const source = feeding(conversion, vertex, index, type, HashSet.empty())
    return Source.$is("Value")(source) && !hasWidget(input) ? noSource : source
  }
  const value = (slot: NodeSpec.InputSlot, raw: unknown): Result.Result<unknown, Problem> =>
    Result.mapBoth(queued(spec.classType, slot, raw), {
      onSuccess: (sent) => wrapList(sent),
      onFailure: (reason) => Problem.cases.QueueTimeValue.make({ node: id, input: slot.name, reason })
    })
  // Input `name` read from what feeds it: a link, a value given by `read`, a
  // subgraph's widget value, which the editor sends as it is, or `otherwise`
  // when nothing does.
  const fromSource = (
    name: string,
    source: Source,
    read: (given: unknown) => Result.Result<unknown, Problem>,
    otherwise: () => Option.Option<Result.Result<unknown, Problem>>
  ): Option.Option<Result.Result<ApiInput, Problem>> =>
    Option.map(
      Source.$match(source, {
        Output: ({ node: origin, slot }) => Option.some(Result.succeed<unknown>([origin, slot])),
        Value: ({ value: given }) => Option.some(read(given)),
        Promoted: ({ value: given }) => Option.some(Result.succeed(wrapList(given))),
        Nothing: () => otherwise(),
        Failed: ({ reason }) =>
          Option.some(Result.fail(Problem.cases.Unresolved.make({ node: id, input: name, reason })))
      }),
      (result) => Result.map(result, (resolved): ApiInput => [name, resolved])
    )
  // What a widget sends, by what it is, unless it works its value out from
  // the others (`computed` below); `holds` reads the value it holds.
  const sending = (
    name: string,
    sends: Sends,
    holds: () => Option.Option<Result.Result<unknown, Problem>>
  ): Option.Option<Result.Result<unknown, Problem>> =>
    Sends.$match(sends, {
      Held: holds,
      Fixed: ({ value: own }) => Option.some(Result.succeed(wrapList(own))),
      Computed: () => Option.none(),
      Nothing: () => Option.none(),
      QueueTime: ({ reason }) =>
        Option.some(Result.fail(Problem.cases.QueueTimeValue.make({ node: id, input: name, reason })))
    })
  // An input of a type the converter knows no widget for can still have one,
  // a custom node's own, whose value the node saved by name.
  const fromWidget = (slot: NodeSpec.InputSlot) =>
    Option.match(drawn(slot), {
      onNone: () =>
        NodeSpec.InputSpec.guards.Link(slot.spec) || NodeSpec.InputSpec.guards.Opaque(slot.spec)
          ? Option.map(
              Option.flatMap(Option.fromUndefinedOr(node.widgets_values_named), (values) =>
                Record.get(values, slot.name)
              ),
              (raw) => value(slot, raw)
            )
          : Option.none(),
      onSome: ({ sends }) =>
        sending(slot.name, sends, () => Option.map(Record.get(savedByName, slot.name), (raw) => value(slot, raw)))
    })
  const inputs = Array.getSomes(
    Array.map(spec.inputs, (slot) =>
      fromSource(
        slot.name,
        Option.match(Option.fromUndefinedOr(inputsByName.get(slot.name)), {
          onNone: () => noSource,
          onSome: ([input, index]) => feedingInput(input, index, slotType(input, slot))
        }),
        (given) => value(slot, given),
        () => fromWidget(slot)
      )
    )
  )
  const addedInputs = Array.getSomes(
    Array.map(added, ([name, { sends }]) =>
      Option.map(
        sending(name, sends, () => Option.none()),
        (result) => Result.map(result, (resolved): ApiInput => [name, resolved])
      )
    )
  )
  // Inputs a dynamic input expanded into, such as `values.value0` or a
  // DynamicCombo's `format.codec`, are sockets the class does not list.
  const dynamic = Array.getSomes(
    Array.map(editorInputs, (input, index) =>
      declaredNames.has(input.name)
        ? Option.none()
        : Option.map(
            fromSource(
              input.name,
              feedingInput(input, index, typeName(input.type)),
              (given) => Result.succeed(wrapList(given)),
              () => Option.none()
            ),
            (result) => [input.name, result] as const
          )
    )
  )
  const fed = new Set(Array.map(dynamic, ([name]) => name))
  // The widgets of the options the DynamicCombos hold and of the rows the
  // DynamicGroups hold, unless a link feeds them.
  const optionWidgets = Array.filterMap(saved, ([slot, raw]) =>
    declaredNames.has(slot.name) || fed.has(slot.name)
      ? Result.failVoid
      : Result.succeed(Result.map(value(slot, raw), (resolved): ApiInput => [slot.name, resolved]))
  )
  const [resolved, unresolved] = Array.separate([
    ...inputs,
    ...addedInputs,
    ...Array.map(dynamic, ([, result]) => result),
    ...optionWidgets
  ])
  const sent = Record.fromEntries(resolved)
  // The widgets that work their value out from the others, unless a link
  // feeds them.
  const computed = Array.filterMap(
    [
      ...Array.getSomes(
        Array.map(spec.inputs, (slot) => Option.map(drawn(slot), (each) => [slot.name, each] as const))
      ),
      ...added
    ],
    ([name, { sends }]): Result.Result<ApiInput, void> =>
      Sends.$is("Computed")(sends) && !Record.has(sent, name)
        ? Result.succeed([name, wrapList(sends.value(sent, saved))])
        : Result.failVoid
  )
  return orProblems(
    [
      id,
      {
        class_type: spec.classType,
        inputs: { ...sent, ...Record.fromEntries(computed) },
        _meta: { title: node.title ?? spec.displayName }
      }
    ],
    [...Array.fromOption(Result.getFailure(widgets)), ...unresolved]
  )
}

// Every node the editor would queue, in its order: not muted or bypassed, not
// editor-only, and not a subgraph instance, whose inner nodes stand in for it.
const convertGraph = (
  conversion: Conversion
): Result.Result<Record<string, ApiNode>, Array.NonEmptyReadonlyArray<Problem>> => {
  const [nodes, problems] = Array.separate(
    Array.filterMap(Graph.entries(Graph.nodes(conversion.graph)), ([vertex, data]) =>
      Vertex.$match(data, {
        SubgraphInputs: () => Result.failVoid,
        SubgraphOutputs: () => Result.failVoid,
        Node: (found) => {
          const { id, node } = found
          if (node.mode === MUTED || node.mode === BYPASSED || Record.has(conversion.virtual, node.type)) {
            return Result.failVoid
          }
          return Result.succeed(
            Option.match(Record.get(conversion.specs, node.type), {
              onNone: () =>
                Result.fail(Array.of(Problem.cases.UnknownNodeClass.make({ node: id, classType: node.type }))),
              onSome: (spec) => convertNode(conversion, vertex, found, spec)
            })
          )
        }
      })
    )
  )
  return orProblems(Record.fromEntries(nodes), Array.flatten(problems))
}

const decodeGroups = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const isGroupNodeType = (type: string) => String.startsWith(type, "workflow>") || String.startsWith(type, "workflow/")

const usesGroupNodes = (editor: EditorWorkflow): boolean =>
  Option.exists(decodeGroups(editor.extra?.["groupNodes"]), (groups) => !Record.isEmptyReadonlyRecord(groups)) ||
  Array.some(editor.nodes, (node) => isGroupNodeType(node.type))

/**
 * Converts a workflow in the editor's format to the API format, with the
 * `NodeSpec`s of its classes (`classTypes` lists them). Editor-only classes
 * are resolved by `VirtualNodes`, even where the server has a class of the
 * same name, as the editor's own class replaces the server's.
 *
 * **Example** (Converting a workflow with a subgraph)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 *
 * Effect.runSync(EditorWorkflow.toApi(editor, specs)) // => Samples.subgraphApi
 * ```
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
  const virtual = yield* VirtualNodes
  const converted = Result.flatMap(flatten(editor, loadDefinitions(editor)), (graph) =>
    convertGraph({ specs, virtual, graph, feeds: feedsOf(graph) })
  )
  return yield* Effect.mapError(Effect.fromResult(converted), (problems) => new ConversionFailed({ problems }))
})

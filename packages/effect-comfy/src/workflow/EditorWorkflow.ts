/**
 * ComfyUI's editor format, the JSON that File > Save, the workflow browser,
 * the template gallery and a PNG's `workflow` chunk hold, and its conversion
 * to the API format that `POST /api/prompt` takes.
 *
 * The schema is loose on purpose: it reads the parts the conversion needs
 * and keeps every other key as it is, so a workflow read with it can be
 * written back unchanged. It reads both versions the editor writes: 0.4
 * (links as `[id, from, fromSlot, to, toSlot, type]` tuples, what Save
 * writes for the root graph) and 1 (links as objects, what subgraph
 * definitions use).
 *
 * `normalize` does what the editor does when it opens a file, which can leave
 * things open or say them in the way of an older editor: it gives each node an
 * id of its own, decides what is linked, and gives a subgraph's node the inputs
 * of the subgraph.
 *
 * `toApi` starts from that and does what the editor does when it queues a
 * workflow, without a browser:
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
 *   node's class, only `null`s are. So is the value that editors before 1.16
 *   saved for an input that its class makes a socket (`forceInput`). A number
 *   or a switch saved as a text is read as one. A node that also saved
 *   `widgets_values_named` is read by name instead, and a widget it does not
 *   name starts at its default (`NamedValuesRestore` turns this off, for the
 *   editor of ComfyUI 0.46), as is one that saved an object keyed by name in
 *   place of the list.
 * - **Links.** A linked input becomes `[node, slot]` and replaces the
 *   widget's value. Inputs are matched by name, since an exported file
 *   drops the slots of unlinked widgets. When an input and the list of links
 *   disagree, the list counts. A link that only the list has is followed into
 *   a subgraph's node, but not into any other, where the editor follows it too.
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
 *   own. An inner widget that an older editor listed on the instance
 *   (`proxyWidgets`) gets an input of the subgraph first, as in the editor. An
 *   input that feeds a DynamicCombo, or a list that grows, gives the instance
 *   the inputs of the option it holds, or a list of its own, and each inner node
 *   it feeds takes those (`model.width` of the instance goes to the inner
 *   node's). An
 *   inner node whose id a root node or an earlier definition's node already
 *   has is renumbered after `last_node_id`. The editor leaves out what is
 *   inside a muted or bypassed instance of the root graph, but queues the
 *   inside of one nested in a subgraph, as if active, while its consumers
 *   still read past it.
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
  Equal,
  Graph,
  HashMap,
  HashSet,
  Option,
  Order,
  pipe,
  Predicate,
  Record,
  Result,
  Schema,
  String,
  Struct
} from "effect"
import type { ApiNode } from "./ApiWorkflow.ts"
import * as ApiGraph from "../internal/apiGraph.ts"
import { itemsOf } from "../internal/itemsOf.ts"
import * as EditorInputs from "./internal/editorInputs.ts"
import * as Format from "./internal/format.ts"
import { restoredValue } from "./internal/restoredValue.ts"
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
 * @since 0.0.5
 * @category models
 */
export type SubgraphSlot = typeof SubgraphSlot.Type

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
 * One reason a workflow cannot be converted. `nodeId` is the id the node has in
 * the API format (`"12:5"` inside a subgraph).
 *
 * From the editor's format (`toApi`):
 *
 * - `Malformed`: the file is not a readable editor-format workflow, or a
 *   subgraph in it contains itself.
 * - `GroupNodes`: the workflow uses legacy group nodes. Opening and saving
 *   it in the editor turns them into subgraphs.
 * - `UnknownNodeClass`: the server has no such class, or its definition fails
 *   there, and it is not an editor-only node with a handler.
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
 * From the API format (`fromApi`, since 0.0.4), besides `UnknownNodeClass`
 * and `QueueTimeValue`:
 *
 * - `EditorOnlyClass`: the class has the name of one of `VirtualNodes`', an
 *   editor-only class that replaces the server's in the editor and is never
 *   queued.
 * - `MalformedLink`: an input holds a list that is not a link, the id of a
 *   node and the number of one of its outputs. ComfyUI reads every list as
 *   a link.
 * - `MissingSource`: an input is linked to a node the workflow does not have.
 * - `MissingOutput`: an input is linked to an output that its source node's
 *   class (`sourceClass`) does not have; `outputs` is how many it has.
 * - `Loop`: `nodes` feed each other in a loop, which ComfyUI cannot run.
 * - `UnknownInput`: the node sets an input that it does not have in the
 *   editor: one its class does not declare, or that the option its
 *   DynamicCombo holds or the rows of its DynamicGroup do not add.
 * - `Unplaceable`: the editor cannot hold the input as the workflow gives
 *   it, for `reason`: a value for an input that is only a socket, a link to
 *   a widget that has no socket, or a value other than the one the editor
 *   sends for a widget of its own.
 *
 * @since 0.0.0
 * @category errors
 */
export const Problem = Schema.TaggedUnion({
  Malformed: { message: Schema.String },
  GroupNodes: {},
  UnknownNodeClass: { nodeId: Schema.String, classType: Schema.String },
  WidgetsMismatch: { nodeId: Schema.String, classType: Schema.String, expected: Schema.Int, actual: Schema.Int },
  QueueTimeValue: { nodeId: Schema.String, input: Schema.String, reason: Schema.String },
  Unresolved: { nodeId: Schema.String, input: Schema.String, reason: Schema.String },
  EditorOnlyClass: { nodeId: Schema.String, classType: Schema.String },
  MalformedLink: { nodeId: Schema.String, input: Schema.String },
  MissingSource: { nodeId: Schema.String, input: Schema.String, source: Schema.String },
  MissingOutput: {
    nodeId: Schema.String,
    input: Schema.String,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) },
  UnknownInput: { nodeId: Schema.String, classType: Schema.String, input: Schema.String },
  Unplaceable: { nodeId: Schema.String, input: Schema.String, reason: Schema.String }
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
 *   nodeId: "5",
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
  UnknownNodeClass: ({ classType, nodeId }) => Format.unknownNodeClass(nodeId, classType),
  WidgetsMismatch: ({ actual, classType, expected, nodeId }) =>
    `Node ${nodeId} (${classType}) saved ${actual} widget values where its class has ${expected}. Open it in ComfyUI and save it again.`,
  QueueTimeValue: ({ input, nodeId, reason }) => `Node ${nodeId}'s ${input}: ${reason}.`,
  Unresolved: ({ input, nodeId, reason }) =>
    `Node ${nodeId}'s ${input}: ${reason}. Reconnect it in ComfyUI and save the workflow again.`,
  EditorOnlyClass: ({ classType, nodeId }) =>
    `Node ${nodeId} is a ${classType}, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it.`,
  MalformedLink: ({ input, nodeId }) => Format.malformedLink(nodeId, input),
  MissingSource: ({ input, nodeId, source }) => Format.missingSource(nodeId, input, source),
  MissingOutput: (link) => Format.missingOutput(link),
  Loop: ({ nodes }) => Format.loop(nodes),
  UnknownInput: ({ classType, input, nodeId }) =>
    `Node ${nodeId} sets "${input}", which ${classType} does not have in the editor, so the editor would not send it. Remove it, or update the node to the version that has it.`,
  Unplaceable: ({ input, nodeId, reason }) => `Node ${nodeId}'s ${input}: ${reason}.`
})

/**
 * A workflow cannot be converted from the editor's format to the API format,
 * or back. `problems` lists every reason, so they can all be fixed in one
 * pass.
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
 * - `Follow`: whatever feeds input `input` of node `nodeId` in the same graph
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
  Follow: { nodeId: NodeId, input: Schema.Int },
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

const followSameSlot: VirtualNode = (node, slot) => Resolution.cases.Follow.make({ nodeId: node.id, input: slot })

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
              onSome: (set) => Resolution.cases.Follow.make({ nodeId: set.id, input: 0 })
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

/**
 * Whether `toApi` reads a node that saved its widgets' values both ways by
 * name (`widgets_values_named`) rather than by position (`widgets_values`):
 * the editor's setting `Comfy.Workflow.NamedValuesRestore`, on unless the
 * user turns it off. The two can disagree, as in a file edited by hand.
 *
 * The editor of ComfyUI 0.48 (ComfyUI_frontend 1.61.13) reads by name. That
 * of ComfyUI 0.46 (1.59.6) reads by position: provide `false` to convert as
 * it does, where the names are used only when the positions do not fit.
 *
 * The client reads it once, when its layer is built, as it does
 * `VirtualNodes`.
 *
 * @since 0.0.4
 * @category conversion
 */
export const NamedValuesRestore = Context.Reference<boolean>("effect-comfy/EditorWorkflow/NamedValuesRestore", {
  defaultValue: () => true
})

// The node as its editor-only class's handler reads it: the values it saved
// by name, which the editor writes in the order of its widgets, as its list.
const restoredByName = (node: Node): Node =>
  node.widgets_values_named === undefined ? node : { ...node, widgets_values: Record.values(node.widgets_values_named) }

// -----------------------------------------------------------------------------
// Flattening into one graph
// -----------------------------------------------------------------------------

// The ids LiteGraph gives a subgraph's input and output sides.
const SUBGRAPH_INPUT = "-10"
const SUBGRAPH_OUTPUT = "-20"

const MUTED = 2
const BYPASSED = 4

// The nodes and links of a workflow or of one of its subgraphs.
type SavedGraph = Pick<Subgraph, "nodes" | "links">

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
// Opening
// -----------------------------------------------------------------------------

// The node ids taken so far while the editor opens a workflow, and the last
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

// One node, as the editor reads it: it keeps its id when that is free, or else
// gets a new one.
const take = (taken: Taken, node: Node): readonly [Taken, Node] => {
  const saved = `${node.id}`
  if (HashSet.has(taken.ids, saved)) {
    const id = freeAfter(taken)
    return [
      { ids: HashSet.add(taken.ids, `${id}`), last: id },
      { ...node, id }
    ]
  }
  const last = Option.match(decodeCountedId(saved), {
    onNone: () => taken.last,
    onSome: (id) => Math.max(taken.last, id)
  })
  return [{ ids: HashSet.add(taken.ids, saved), last }, node]
}

const withEnds = (link: Link, idOf: (was: NodeId) => NodeId): Link =>
  isTupleLink(link)
    ? [link[0], idOf(link[1]), link[2], idOf(link[3]), link[4], ...Array.drop(link, 5)]
    : { ...link, origin_id: idOf(link.origin_id), target_id: idOf(link.target_id) }

const withOriginSlot = (link: Link, slot: number): Link =>
  isTupleLink(link)
    ? [link[0], link[1], slot, link[3], link[4], ...Array.drop(link, 5)]
    : { ...link, origin_slot: slot }

const withTargetSlot = (link: Link, slot: number): Link =>
  isTupleLink(link)
    ? [link[0], link[1], link[2], link[3], slot, ...Array.drop(link, 5)]
    : { ...link, target_slot: slot }

// The input or the output of a node that a link is at.
const socketAt = (node: NodeId, slot: number): string => `${slot}:${node}`

// A link as a node names it.
const linkInto = (node: NodeId, link: number): string => `${link}:${node}`

// The nodes and links of a graph, agreeing on what is linked. The list of links
// decides. A link ends at the input of its target that names it (the one whose
// place it has, when several do), and an input that names any other is not
// linked. Of links into one input or into one output of a subgraph, whether by
// the slot they are saved with or by the one they get, the one that an input
// names is left, or else the first.
//
// One that no input names ends at the input its slot counts to in the node as
// the editor builds it. The inputs of a node that `isBuilt` are those, so it is
// linked there. In any other it is only left in the list.
const joined = (nodes: ReadonlyArray<Node>, saved: ReadonlyArray<Link>, isBuilt: (node: Node) => boolean) => {
  const inputsNaming = Array.groupBy(
    Array.flatMap(nodes, ({ id, inputs = [] }) =>
      Array.filterMap(inputs, ({ link }, slot) =>
        Predicate.isNotNullish(link) ? Result.succeed({ slot, by: linkInto(id, link) }) : Result.failVoid
      )
    ),
    ({ by }) => by
  )
  const placed = Array.map(saved, (link) => {
    const [id, { origin, originSlot, target, targetSlot }] = savedLink(link)
    const naming = Array.map(
      Option.getOrElse(Record.get(inputsNaming, linkInto(target, id)), () => []),
      ({ slot }) => slot
    )
    const slot = Array.contains(naming, targetSlot) ? targetSlot : (naming[0] ?? targetSlot)
    return {
      id,
      link: withTargetSlot(link, slot),
      isNamed: Array.isReadonlyArrayNonEmpty(naming),
      from: socketAt(origin, originSlot),
      savedInto: socketAt(target, targetSlot),
      into: socketAt(target, slot)
    }
  })
  const [named, unnamed] = Array.partition(placed, (each) => (each.isNamed ? Result.succeed(each) : Result.fail(each)))
  // The last entry for a socket counts.
  const claimed = new Map(
    Array.map(Array.reverse([...named, ...unnamed]), ({ id, savedInto }) => [savedInto, id] as const)
  )
  const claiming = Array.filter(unnamed, ({ id, savedInto }) => claimed.get(savedInto) === id)
  const at = new Map(Array.map(Array.reverse([...named, ...claiming]), ({ id, into }) => [into, id] as const))
  const left = Array.filter(placed, ({ id, into }) => at.get(into) === id)
  const starting = Array.groupBy(left, ({ from }) => from)
  return {
    nodes: Array.map(nodes, (node): Node => ({
      ...node,
      ...(node.inputs === undefined
        ? {}
        : {
            inputs: Array.map(node.inputs, (input, slot) => {
              const link = at.get(socketAt(node.id, slot))
              return link === input.link ? input : { ...input, link: isBuilt(node) ? (link ?? null) : null }
            })
          }),
      ...(node.outputs === undefined
        ? {}
        : {
            outputs: Array.map(node.outputs, (output, slot) => ({
              ...output,
              links: Array.map(
                Option.getOrElse(Record.get(starting, socketAt(node.id, slot)), () => []),
                ({ id }) => id
              )
            }))
          })
    })),
    links: Array.map(left, ({ link }) => link)
  }
}

// Whether an input comes with another, as those of an option do with a DynamicCombo (`format.codec`).
const isUnder = (name: string, input: string): boolean => String.startsWith(name, `${input}.`)

// The inputs that the editor builds a subgraph's node with, one for each of the
// subgraph's: as the node saved it, by its name, or else a new one. Then those
// that the node saved under one of these.
const socketsFor = (inputs: ReadonlyArray<SubgraphSlot>, saved: ReadonlyArray<InputSlot>): ReadonlyArray<InputSlot> => {
  const left = new Map<string, Array<InputSlot>>()
  for (const input of saved) {
    left.set(input.name, [...(left.get(input.name) ?? []), input])
  }
  const names = new Set(Array.map(inputs, ({ name }) => name))
  return [
    ...Array.map(
      inputs,
      ({ label, name, type }): InputSlot =>
        left.get(name)?.shift() ?? {
          name,
          type,
          ...Record.getSomes({ label: Option.fromUndefinedOr(label) }),
          link: null
        }
    ),
    ...Array.filter(saved, ({ name }) => !names.has(name) && Array.some(inputs, (input) => isUnder(name, input.name)))
  ]
}

const decodeWidgetName = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.NonEmptyString }))

// The name of the widget that an input saves under `widget`, by which the
// editor finds it.
const widgetOf = (input: InputSlot): Option.Option<string> =>
  Option.map(decodeWidgetName(input.widget), ({ name }) => name)

const decodeLinkIds = Schema.decodeUnknownOption(Schema.Array(Schema.Finite))

// A subgraph with these nodes and links. Its inputs and outputs name the links
// they have (`linkIds`), and the links of an input are in the order it names
// them, whatever that of the list: it shows the widget of the first.
const linkedTo = (
  subgraph: Subgraph,
  { links, nodes }: { readonly nodes: ReadonlyArray<Node>; readonly links: ReadonlyArray<Link> }
): Subgraph => {
  const byId = new Map(Array.map(links, (link) => [savedLink(link)[0], link] as const))
  const from = Array.groupBy(links, (link) => {
    const [, { origin, originSlot, target, targetSlot }] = savedLink(link)
    return origin === SUBGRAPH_INPUT ? socketAt(origin, originSlot) : socketAt(target, targetSlot)
  })
  const idsAt = (side: string, slot: number, own: unknown) => {
    const listed = Array.map(
      Option.getOrElse(Record.get(from, socketAt(side, slot)), () => []),
      (link) => savedLink(link)[0]
    )
    const there = new Set(listed)
    const named = Array.filter(
      Option.getOrElse(decodeLinkIds(own), () => []),
      (id) => there.has(id)
    )
    return { listed, linkIds: Array.fromIterable(new Set([...named, ...listed])) }
  }
  const inputs = Array.map(subgraph.inputs ?? [], (input, slot) => ({
    input,
    ...idsAt(SUBGRAPH_INPUT, slot, input["linkIds"])
  }))
  // Which link comes in the place of each.
  const moved = new Map(Array.flatMap(inputs, ({ linkIds, listed }) => Array.zip(listed, linkIds)))
  return {
    ...subgraph,
    nodes,
    links: Array.map(links, (link) => byId.get(moved.get(savedLink(link)[0]) ?? NaN) ?? link),
    ...(subgraph.inputs === undefined
      ? {}
      : { inputs: Array.map(inputs, ({ input, linkIds }) => ({ ...input, linkIds })) }),
    ...(subgraph.outputs === undefined
      ? {}
      : {
          outputs: Array.map(subgraph.outputs, (output, slot) => ({
            ...output,
            linkIds: idsAt(SUBGRAPH_OUTPUT, slot, output["linkIds"]).linkIds
          }))
        })
  }
}

// One graph as the editor opens it after those that have the ids `taken`, and
// the id that each of its nodes has now. A node that gets a new one keeps its
// links, unless it shared its own with another node: a link that names a shared
// id is one of the node that has it in the end. `subgraphs` are all of the
// workflow's, by id.
const openGraph = (taken: Taken, subgraphs: ReadonlyMap<string, Subgraph>, saved: SavedGraph) => {
  const [after, nodes] = Array.mapAccum(saved.nodes, taken, (before, node) => take(before, node))
  const ids = new Map<string, Option.Option<NodeId>>()
  for (const [{ id: was }, { id }] of Array.zip(saved.nodes, nodes)) {
    ids.set(`${was}`, ids.has(`${was}`) ? Option.none() : Option.some(id))
  }
  const idOf = (was: NodeId): NodeId =>
    Option.getOrElse(Option.flatten(Option.fromUndefinedOr(ids.get(`${was}`))), () => was)
  const links = firstOfEach(saved.links ?? [], (link) => `${savedLink(link)[0]}`)
  return {
    taken: after,
    idOf,
    ...joined(
      Array.map(nodes, (node): Node => {
        const subgraph = subgraphs.get(node.type)
        return subgraph === undefined ? node : { ...node, inputs: socketsFor(subgraph.inputs ?? [], node.inputs ?? []) }
      }),
      Array.map(links, (link) => withEnds(link, (was) => idOf(was))),
      ({ type }) => subgraphs.has(type)
    )
  }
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

const idsOf = (nodes: ReadonlyArray<Node>): HashSet.HashSet<string> =>
  HashSet.fromIterable(Array.map(nodes, ({ id }) => `${id}`))

const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))
const decodeKeyed = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
const decodeProxy = Schema.decodeUnknownOption(Schema.TupleWithRest(Schema.Tuple([NodeId]), [Schema.Unknown]))
const decodeExposure = Schema.decodeUnknownOption(Schema.StructWithRest(Schema.Struct({ sourceNodeId: NodeId }), Rest))

// A subgraph's node with the new ids of the nodes in it that its properties
// name: those whose widgets an older editor showed on it (`proxyWidgets`), and
// those whose pictures it shows.
const naming = (node: Node, idOf: (was: NodeId) => NodeId): Node => {
  const renumbered = (was: NodeId) => {
    const now = idOf(was)
    return `${now}` === `${was}` ? Result.failVoid : Result.succeed(`${now}`)
  }
  return Option.match(decodeKeyed(node["properties"]), {
    onNone: () => node,
    onSome: (properties) => {
      const renamedIn = (name: string, rename: (entry: unknown) => Option.Option<unknown>) =>
        Option.map(
          Option.flatMap(Record.get(properties, name), (saved) => decodeList(saved)),
          (entries) => Array.map(entries, (entry) => Option.getOrElse(rename(entry), () => entry))
        )
      return {
        ...node,
        properties: {
          ...properties,
          ...Record.getSomes({
            proxyWidgets: renamedIn("proxyWidgets", (entry) =>
              Option.filterMap(decodeProxy(entry), ([id, ...rest]) =>
                Result.map(renumbered(id), (now) => [now, ...rest])
              )
            ),
            previewExposures: renamedIn("previewExposures", (entry) =>
              Option.filterMap(decodeExposure(entry), (each) =>
                Result.map(renumbered(each.sourceNodeId), (now) => ({ ...each, sourceNodeId: now }))
              )
            )
          })
        }
      }
    }
  })
}

// The workflow with the ids and links that its nodes have once the editor has
// opened it, and all its subgraphs in one list. All else is as the file has it.
const settled = (editor: EditorWorkflow): EditorWorkflow => {
  const definitions = firstOfEach(subgraphsOf(editor.definitions), (subgraph) => subgraph.id)
  const byId = new Map(Array.map(definitions, (subgraph) => [subgraph.id, subgraph] as const))
  const [{ last }, opened] = Array.mapAccum(
    definitions,
    { ids: idsOf(editor.nodes), last: lastNodeId(editor) },
    (before, { definitions: _, ...subgraph }) => {
      const { idOf, taken, ...graph } = openGraph(before, byId, {
        nodes: firstOfEach(subgraph.nodes, ({ id }) => `${id}`),
        links: subgraph.links
      })
      return [taken, { idOf, subgraph: linkedTo(subgraph, graph) }] as const
    }
  )
  const renames = new Map(Array.map(opened, ({ idOf, subgraph }) => [subgraph.id, idOf] as const))
  const renamed = (nodes: ReadonlyArray<Node>): ReadonlyArray<Node> =>
    Array.map(nodes, (node) => {
      const idOf = renames.get(node.type)
      return idOf === undefined ? node : naming(node, idOf)
    })
  const subgraphs = Array.map(opened, ({ subgraph }) => ({ ...subgraph, nodes: renamed(subgraph.nodes) }))
  const taken = { ids: idsOf(Array.flatMap(subgraphs, (each) => each.nodes)), last }
  const { links, nodes } = openGraph(taken, byId, editor)
  return { ...editor, nodes: renamed(nodes), links, definitions: { ...editor.definitions, subgraphs } }
}

// -----------------------------------------------------------------------------
// Parts
// -----------------------------------------------------------------------------

/**
 * Some of a workflow's nodes, by the id each has in the editor (`normalize`),
 * and of its groups, by their place in its list of groups.
 *
 * @since 0.0.5
 * @category models
 */
export interface Part {
  readonly nodes: ReadonlyArray<string>
  readonly groups: ReadonlyArray<number>
}

const decodeReroute = Schema.decodeUnknownOption(
  Schema.StructWithRest(Schema.Struct({ linkIds: Schema.Array(Schema.Finite) }), Rest)
)
const decodeLinkExtension = Schema.decodeUnknownOption(
  Schema.StructWithRest(Schema.Struct({ id: Schema.Finite }), Rest)
)
const decodeGroupNode = Schema.decodeUnknownOption(
  Schema.Struct({ nodes: Schema.Array(Schema.Struct({ type: Schema.String })) })
)

// The subgraphs and the legacy group nodes that these nodes of a settled
// workflow are made of, all the way down. Of what a subgraph has under `extra`
// only that comes along which says how it looks: an extension can keep anything there.
const looks = ["workflowRendererVersion", "reroutes", "linkExtensions", "linkPresentation"]
const madeOf = (editor: EditorWorkflow, nodes: ReadonlyArray<Node>) => {
  const definitions = editor.definitions?.subgraphs ?? []
  const groupNodes = Option.getOrElse(decodeKeyed(editor.extra?.["groupNodes"]), () => ({}))
  const inner = new Map<string, ReadonlyArray<{ readonly type: string }>>([
    ...Array.map(definitions, ({ id, nodes: own }) => [id, own] as const),
    ...Array.flatMap(Record.toEntries(groupNodes), ([name, group]) => {
      const own = Option.match(decodeGroupNode(group), { onNone: () => [], onSome: (each) => each.nodes })
      return Array.map(groupNodeTypes(name), (type) => [type, own] as const)
    })
  ])
  const types = new Set(Array.map(nodes, ({ type }) => type))
  // It goes on to those that are added on the way.
  for (const type of types) {
    for (const each of inner.get(type) ?? []) {
      types.add(each.type)
    }
  }
  return {
    subgraphs: Array.map(
      Array.filter(definitions, ({ id }) => types.has(id)),
      (subgraph) => ({
        ...subgraph,
        ...Record.getSomes({
          extra: Option.map(decodeKeyed(subgraph["extra"]), (extra) =>
            Record.filter(extra, (_, key) => Array.contains(looks, key))
          )
        })
      })
    ),
    groupNodes: Record.filter(groupNodes, (_, name) => Array.some(groupNodeTypes(name), (type) => types.has(type)))
  }
}

/**
 * Part of a workflow as one of its own: what copying these nodes and groups in
 * the editor and pasting them into a new workflow gives, but for the ids, which
 * stay. It has the links between the nodes, with the reroute dots on them, and
 * the subgraphs that the nodes use. An input whose link is cut is no longer
 * linked, and its widget has the value it was saved with.
 *
 * Nothing else is taken over, so to share the part gives nothing else of the
 * workflow away: not the name of a group that was left out, say, or the prompt
 * of a run that an extension keeps under `extra`.
 *
 * **Example** (Taking two nodes out of a workflow)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const part = EditorWorkflow.pick(editor, { nodes: ["4", "3"], groups: [] })
 *
 * Array.map(part.nodes, ({ type }) => type) // => ["KSampler", "CheckpointLoaderSimple"]
 * part.links // => [[1, 4, 0, 3, 0, "MODEL"]]
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const pick = (saved: EditorWorkflow, part: Part): EditorWorkflow => {
  const editor = settled(saved)
  const ids = HashSet.fromIterable(part.nodes)
  const nodes = Array.filter(editor.nodes, (node) => HashSet.has(ids, `${node.id}`))
  const links = Array.filter(editor.links ?? [], (link) => {
    const [, { origin, target }] = savedLink(link)
    return HashSet.has(ids, origin) && HashSet.has(ids, target)
  })
  const linkIds = HashSet.fromIterable(Array.map(links, (link) => savedLink(link)[0]))
  const isKept = (link: number): boolean => HashSet.has(linkIds, link)
  const { groupNodes, subgraphs: used } = madeOf(editor, nodes)
  // Version 0.4 keeps the reroute dots under `extra`, version 1 at the root.
  const reroutes = (all: unknown) =>
    Option.map(Option.fromNullishOr(all), (list) =>
      Array.filter(
        Array.map(
          itemsOf(list, (item) => decodeReroute(item)),
          ({ floating: _, ...dot }) => ({ ...dot, linkIds: Array.filter(dot.linkIds, (link) => isKept(link)) })
        ),
        (dot) => Array.isReadonlyArrayNonEmpty(dot.linkIds)
      )
    )
  const extra = editor.extra ?? {}
  return {
    ...Struct.pick(editor, ["version", "last_node_id", "last_link_id", "state"]),
    nodes: Array.map(nodes, (node) => ({
      ...node,
      ...(node.inputs === undefined
        ? {}
        : {
            inputs: Array.map(node.inputs, (input) =>
              Predicate.isNullish(input.link) || isKept(input.link) ? input : { ...input, link: null }
            )
          }),
      ...(node.outputs === undefined
        ? {}
        : {
            outputs: Array.map(node.outputs, (output) =>
              Predicate.isNullish(output.links)
                ? output
                : { ...output, links: Array.filter(output.links, (link) => isKept(link)) }
            )
          })
    })),
    links,
    groups: Array.filter(
      Option.getOrElse(decodeList(editor["groups"]), () => []),
      (_, index) => Array.contains(part.groups, index)
    ),
    ...Record.getSomes({ reroutes: reroutes(editor["reroutes"]) }),
    definitions: { subgraphs: used },
    extra: Record.getSomes({
      frontendVersion: Record.get(extra, "frontendVersion"),
      workflowRendererVersion: Record.get(extra, "workflowRendererVersion"),
      reroutes: reroutes(extra["reroutes"]),
      linkExtensions: Option.map(Option.fromNullishOr(extra["linkExtensions"]), (list) =>
        Array.filter(
          itemsOf(list, (item) => decodeLinkExtension(item)),
          ({ id }) => isKept(id)
        )
      ),
      linkPresentation: Option.map(decodeKeyed(extra["linkPresentation"]), (all) =>
        Record.filter(all, (_, id) => isKept(Number(id)))
      ),
      groupNodes: Option.liftPredicate(groupNodes, (all) => !Record.isEmptyReadonlyRecord(all))
    })
  }
}

// -----------------------------------------------------------------------------
// The flattened graph
// -----------------------------------------------------------------------------

// One graph of a normalized workflow, its own or a subgraph's.
interface Loaded {
  readonly nodes: ReadonlyArray<Node>
  readonly links: ReadonlyMap<number, SavedLink>
}

interface Definition extends Loaded, Opening {
  // The widget that each of its inputs shows, with what the nodes in it save.
  readonly promoted: ReadonlyArray<Option.Option<Promoted>>
}

// The root graph and the subgraph definitions, by id.
interface Opened {
  readonly root: Loaded
  readonly definitions: ReadonlyMap<string, Definition>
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
 *   the instance's input index, like a node's. The first are the subgraph's
 *   inputs (`normalize`), and then come those that the instance has of its own
 *   (`Owned`). One that is not linked reads the instance's widget for it,
 *   `promoted[k]`. `types[k]` is its type.
 * - `SubgraphOutputs`: the instance's outputs side, whose output `k` passes
 *   on what the definition links to its output `k`.
 */
type Vertex = Data.TaggedEnum<{
  Node: {
    readonly id: string
    readonly node: Node
    readonly siblings: Siblings
  }
  SubgraphInputs: {
    readonly promoted: ReadonlyArray<Option.Option<Promoted>>
    readonly types: ReadonlyArray<string>
  }
  SubgraphOutputs: {}
}>

// A value that is sent, and where it is saved: the node that holds it, and the
// name of its widget there.
interface Held {
  readonly node: string
  readonly widget: string
  readonly value: unknown
}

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
  readonly saved: Option.Option<Held>
  readonly from: { readonly node: Node; readonly widget: string }
}

// What the node of a subgraph shows for its input `slot`. The value that it
// holds itself comes before one from further in. The widgets of what it has
// beside the subgraph's inputs are its own.
const shownAt = ({ promoted }: Definition, node: Node, slot: number): Option.Option<Promoted> =>
  Option.flatMap(Array.get(node.inputs ?? [], slot), (input) => {
    const ownValue = Option.map(Record.get(node.widgets_values_named ?? {}, input.name), (value): Held => ({
      node: `${node.id}`,
      widget: input.name,
      value
    }))
    return Option.match(Array.get(promoted, slot), {
      onNone: () => Option.map(widgetOf(input), (widget) => ({ from: { node, widget }, saved: ownValue })),
      onSome: (shown) => Option.map(shown, ({ from, saved }) => ({ from, saved: Option.orElse(ownValue, () => saved) }))
    })
  })

// The widget behind each input of a subgraph, which is further in than the one
// it shows when that is a nested subgraph's node's. `definitions` are those of
// the subgraphs in it: one that is in itself is none of them, and shows none.
const promotions = (
  definitions: ReadonlyMap<string, Definition>,
  subgraphs: ReadonlySet<string>,
  { inputs, subgraph: { nodes } }: Opening
): ReadonlyArray<Option.Option<Promoted>> => {
  const byId = new Map(Array.map(nodes, (node) => [`${node.id}`, node] as const))
  return Array.map(inputs, ({ shows }) =>
    Option.flatMap(shows, ({ node: id, slot, widget }) =>
      Option.flatMap(Option.fromUndefinedOr(byId.get(id)), (node) => {
        const nested = definitions.get(node.type)
        if (nested !== undefined) {
          return shownAt(nested, node, slot)
        }
        return subgraphs.has(node.type) ? Option.none() : Option.some({ from: { node, widget }, saved: Option.none() })
      })
    )
  )
}

const load = ({ definitions, links, nodes }: EditorWorkflow, reading: Reading): Opened => {
  const subgraphs = definitions?.subgraphs ?? []
  const ids = new Set(Array.map(subgraphs, ({ id }) => id))
  const loaded = new Map<string, Definition>()
  for (const subgraph of innermostFirst(subgraphs)) {
    const opening = { subgraph, inputs: openInputs(reading, loaded, subgraph) }
    loaded.set(subgraph.id, {
      ...opening,
      nodes: subgraph.nodes,
      links: linksById(subgraph.links),
      promoted: promotions(loaded, ids, opening)
    })
  }
  return { root: { nodes, links: linksById(links) }, definitions: loaded }
}

const Vertex = Data.taggedEnum<Vertex>()

interface Wire {
  readonly originSlot: number
  readonly targetSlot: number
}

type Flat = Graph.DirectedGraph<Vertex, Wire>

// An input that a subgraph instance has of its own, which goes with one of the
// subgraph's (`engine.seed` with `engine`). In the prompt, each node that the
// subgraph's input feeds has it too, under the name of its own input
// (`ExecutableNodeDTO._ownedInputs`).
interface Owned {
  readonly input: InputSlot
  // Its place on the instance's inputs side.
  readonly slot: number
  // What its name has after that of the subgraph's input (`.seed`).
  readonly rest: string
}

// A subgraph instance's inputs and outputs sides.
interface Boundary {
  readonly inputs: Graph.NodeIndex
  readonly outputs: Graph.NodeIndex
  // What it has of its own, by the subgraph's input that it goes with.
  readonly owned: ReadonlyMap<number, ReadonlyArray<Owned>>
}

const ownedOn = ({ subgraph }: Definition, { inputs = [] }: Node): Boundary["owned"] => {
  const shared = subgraph.inputs ?? []
  const own = Array.drop(
    Array.map(inputs, (input, slot) => ({ input, slot })),
    shared.length
  )
  return new Map(
    Array.isReadonlyArrayNonEmpty(own)
      ? Array.map(shared, ({ name }, at) => [
          at,
          Array.map(
            Array.filter(own, ({ input }) => isUnder(input.name, name)),
            (each) => ({ ...each, rest: String.slice(each.input.name, name.length) })
          )
        ])
      : []
  )
}

// One graph to add: the root, or a subgraph instance's definition at `path`.
interface Scope extends Loaded {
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
  definitions: ReadonlyMap<string, Definition>,
  { boundary, links, nodes, path, within }: Scope,
  restoreNamed: boolean
): ReadonlyArray<Problem> => {
  // Where an edge from a node of this graph starts, and where one into it
  // ends. A muted or bypassed instance nested in a subgraph also passes
  // its inputs to the nodes inside it, in `alsoInto`.
  const sources = new Map<string, Graph.NodeIndex>()
  const targets = new Map<string, Graph.NodeIndex>()
  const alsoInto = new Map<string, Graph.NodeIndex>()
  const siblings: Siblings = {
    nodes: restoreNamed ? Array.map(nodes, (node) => restoredByName(node)) : nodes,
    vertices: targets
  }
  const problems: Array<Problem> = []
  // The nodes with all their inputs, of which the last come from these places on
  // the inputs side around them.
  const placed: Array<{ readonly node: Node; readonly from: ReadonlyArray<number> }> = []
  if (boundary !== undefined) {
    sources.set(SUBGRAPH_INPUT, boundary.inputs)
  }
  for (const saved of nodes) {
    const id = `${saved.id}`
    const at = [...path, id]
    const off = saved.mode === MUTED || saved.mode === BYPASSED
    const definition = definitions.get(saved.type)
    const given = Array.flatMap(saved.inputs ?? [], ({ link, name }) => {
      const from = Predicate.isNotNullish(link) ? links.get(link) : undefined
      return from?.origin === SUBGRAPH_INPUT
        ? Array.map(boundary?.owned.get(from.originSlot) ?? [], ({ input, rest, slot }) => ({
            input: { ...input, name: `${name}${rest}`, link: null },
            slot
          }))
        : []
    })
    const node = Array.isReadonlyArrayNonEmpty(given)
      ? { ...saved, inputs: [...(saved.inputs ?? []), ...Array.map(given, ({ input }) => input)] }
      : saved
    placed.push({ node, from: Array.map(given, ({ slot }) => slot) })
    if (definition !== undefined && Array.contains(within, definition.subgraph.id)) {
      problems.push(
        Problem.cases.Malformed.make({
          message: `subgraph ${definition.subgraph.name ?? definition.subgraph.id} contains itself (node ${Array.join(at, ":")})`
        })
      )
    } else if (definition !== undefined && (boundary !== undefined || !off)) {
      const inside = [...within, definition.subgraph.id]
      const inner: Boundary = {
        inputs: Graph.addNode(
          graph,
          Vertex.SubgraphInputs({
            // An input that is linked reads the link.
            promoted: Array.map(node.inputs ?? [], ({ link }, slot) =>
              Predicate.isNotNullish(link) ? Option.none() : shownAt(definition, node, slot)
            ),
            types: Array.map(node.inputs ?? [], ({ type }) => typeName(type))
          })
        ),
        outputs: Graph.addNode(graph, Vertex.SubgraphOutputs()),
        owned: ownedOn(definition, node)
      }
      problems.push(
        ...addScope(
          graph,
          definitions,
          {
            nodes: definition.nodes,
            links: definition.links,
            path: at,
            boundary: inner,
            within: inside
          },
          restoreNamed
        )
      )
      if (!off) {
        targets.set(id, inner.inputs)
        sources.set(id, inner.outputs)
        continue
      }
      alsoInto.set(id, inner.inputs)
    }
    const vertex = Graph.addNode(graph, Vertex.Node({ id: Array.join(at, ":"), node, siblings }))
    targets.set(id, vertex)
    sources.set(id, vertex)
  }
  // Every vertex of this graph exists now, so a link can name any of them.
  const wire = (origin: string, originSlot: number, target: Graph.NodeIndex, targetSlot: number): void => {
    const source = sources.get(origin)
    if (source !== undefined) {
      Graph.addEdge(graph, source, target, { originSlot, targetSlot })
    }
  }
  // A node's input follows the link it names. One that no input names, as editors
  // leave behind, is not followed, though ComfyUI 0.48's connects it. `normalize`
  // has put those that end at a subgraph's node in its inputs.
  for (const { from, node } of placed) {
    const { inputs = [] } = node
    const ends = Array.filter([targets.get(`${node.id}`), alsoInto.get(`${node.id}`)], (end) => end !== undefined)
    for (const target of ends) {
      for (const [targetSlot, input] of inputs.entries()) {
        const link = Predicate.isNotNullish(input.link) ? links.get(input.link) : undefined
        if (link !== undefined) {
          wire(link.origin, link.originSlot, target, targetSlot)
        }
      }
      for (const [index, originSlot] of from.entries()) {
        wire(SUBGRAPH_INPUT, originSlot, target, inputs.length - from.length + index)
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
  { definitions, root }: Opened,
  restoreNamed: boolean
): Result.Result<Flat, Array.NonEmptyReadonlyArray<Problem>> => {
  const graph = Graph.beginMutation(Graph.directed<Vertex, Wire>())
  const problems = addScope(graph, definitions, { ...root, path: [], boundary: undefined, within: [] }, restoreNamed)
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
  Value: { readonly found: Held }
  Promoted: { readonly found: Held }
  Nothing: {}
  Failed: { readonly reason: string }
}>

const Source = Data.taggedEnum<Source>()

const noSource: Source = Source.Nothing()

interface Conversion extends Reading {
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
const isFromSubgraph = ({ feeds, graph }: Conversion, vertex: Graph.NodeIndex, slot: number): boolean =>
  Option.exists(
    Option.flatMap(Option.fromUndefinedOr(feeds.get(vertex)?.get(slot)), ({ source }) => Graph.getNode(graph, source)),
    (from) => Vertex.$is("SubgraphInputs")(from)
  )

// The type that input `slot` of `vertex` looks for behind its link: its `own`, or
// what the input of the subgraph around looks for when it reads that one.
const soughtType = (conversion: Conversion, vertex: Graph.NodeIndex, slot: number, own: string): string =>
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
    onSome: (handler) =>
      Resolution.match(handler(conversion.restoreNamed ? restoredByName(node) : node, slot, siblings.nodes), {
        Follow: (follow) =>
          Option.match(Option.fromUndefinedOr(siblings.vertices.get(`${follow.nodeId}`)), {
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

// One entry a widget saves, as `fromApi` writes it: the value the widget
// holds, a value of its own, the mode a "control after generate" choice is
// saved in, or one of a bounding box's fields, which the editor saves after
// the box: the box's own, or else its default's
// (`{ x: 0, y: 0, width: 512, height: 512 }`). A value of its own that belongs
// to another widget, such as a button beside the input's, has that widget's
// `name`.
type Fill = Data.TaggedEnum<{
  Holding: {}
  Always: { readonly value: unknown; readonly name?: string }
  Control: {}
  BoxField: { readonly field: "x" | "y" | "width" | "height"; readonly otherwise: number }
}>

const Fill = Data.taggedEnum<Fill>()

const holding = Fill.Holding()
const always = (value: unknown, name?: string): Fill => Fill.Always({ value, ...(name === undefined ? {} : { name }) })
const controlMode = Fill.Control()
const boxField = (field: "x" | "y" | "width" | "height", otherwise: number): Fill => Fill.BoxField({ field, otherwise })

// The entry `fill` saves for a widget that holds `holds`.
const filled = (fill: Fill, holds: unknown, control: NodeSpec.ControlMode): unknown =>
  Fill.$match(fill, {
    Holding: () => holds,
    Always: ({ value }) => value,
    Control: () => control,
    BoxField: ({ field, otherwise }) =>
      Predicate.isObject(holds) && Predicate.hasProperty(holds, field) && Predicate.isNumber(holds[field])
        ? holds[field]
        : otherwise
  })

// The widgets the editor draws for an input: the entries they save, which
// `toApi` reads as many of and `fromApi` writes each of (the input's own value
// first, for widgets that send what they hold), and what they send.
// `socketless` when the editor gives the input no socket.
interface Drawn {
  readonly saves: ReadonlyArray<Fill>
  readonly sends: Sends
  readonly socketless?: true
}

const held = (...after: ReadonlyArray<Fill>): Drawn => ({ saves: [holding, ...after], sends: Sends.Held() })
const unsent = (...saves: ReadonlyArray<Fill>): Drawn => ({ saves, sends: Sends.Nothing() })
const fixed = (value: unknown, ...saves: ReadonlyArray<Fill>): Drawn => ({ saves, sends: Sends.Fixed({ value }) })
const atQueue = (reason: string, ...saves: ReadonlyArray<Fill>): Drawn => ({
  saves,
  sends: Sends.QueueTime({ reason })
})

// A 3D view: its own value is always empty. For a viewer, the editor sends
// its camera instead, which ComfyUI's 3D preview and save nodes do without:
// they start from a view of their own.
const view3d = fixed("", always(""))

// The upload buttons of Comfy.UploadImage (for images and videos) and
// Comfy.UploadAudio, which save `"image"` and `""`.
const imageUpload = unsent(always("image"))
const audioUpload = unsent(always(""))

// The widgets the editor draws for types of its own (ComfyUI_frontend
// 1.59.6), by type: `EditorInputs.widgetTypes`, which `NodeSuggestions` reads
// for the same reason. The value types' widgets are `valueWidget`'s.
const typeWidgets: Readonly<Record<(typeof EditorInputs.widgetTypes)[number], Drawn>> = {
  COLOR: held(),
  COLORS: held(),
  BOUNDING_BOXES: held(),
  CURVE: held(),
  COMPOSITOR: held(),
  VIDEO_EDIT: held(),
  PAINTER: held(),
  RANGE: held(),
  TEXTAREA: held(),
  MARKDOWN: held(),
  CHART: held(),
  GALLERIA: held(),
  LIGHT_INFO_PREVIEW: held(),
  COMFY_BRANCH_SELECTOR: held(),
  COMFY_BRANCH_INPUT_NAMES: { ...held(), socketless: true },
  // The box, then its x, y, width and height fields, saved but not sent.
  BOUNDING_BOX: held(boxField("x", 0), boxField("y", 0), boxField("width", 512), boxField("height", 512)),
  // Filled in only when the node runs.
  IMAGECOMPARE: fixed(["", ""]),
  RESOLUTION_PREVIEW: unsent(),
  CAMERA_INFO_STATE: unsent(),
  AUDIO_UI: unsent(),
  CAMERA_ANGLE_VIEW: unsent(holding),
  // How many rows a DynamicGroup holds, followed by the rows' fields
  // (`NodeSpec.expandedInputs`), in a hidden widget (`dynamicGroupWidget.ts`).
  COMFY_DYNAMICGROUP_V3: { ...unsent(holding), socketless: true },
  IMAGEUPLOAD: imageUpload,
  AUDIOUPLOAD: audioUpload,
  PREVIEW_3D: view3d,
  LOAD_3D: view3d,
  LOAD_3D_ADVANCED: view3d,
  WEBCAM: atQueue(
    "the editor takes a picture with the webcam for this when it queues; load one with LoadImage instead",
    holding
  ),
  // The recording, then its record button. A recording is never saved, so
  // the editor sends no file name, which ComfyUI fails on only if the node
  // runs.
  AUDIO_RECORD: fixed("", always(""), always(""))
}

const editorWidgets: Readonly<Record<string, Drawn>> = typeWidgets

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
    image: atQueue(
      "the editor renders the scene in its 3D viewer for this when it queues, which only it can do",
      always("upload3dmodel", "upload 3d model"),
      always("uploadExtraResources", "upload extra resources"),
      always("clear", "clear"),
      always("")
    )
  },
  // A 3D preview (load3dLazy.ts).
  Preview3D: { image: view3d },
  SaveGLB: { image: view3d },
  // Followed by its options, `comboOptions`.
  CustomCombo: {
    index: { saves: [holding], sends: Sends.Computed({ value: (sent, widgets) => comboIndex(sent, widgets) }) }
  }
}

const widgetsByClass: Readonly<Record<string, Readonly<Record<string, Drawn>>>> = classWidgets

// What a list saves that the editor fetches the choices of: the switch and the
// button after it (`useRemoteWidget.ts`). One of several choices has neither.
const refreshes = ({ multiselect, remote }: typeof NodeSpec.InputSpec.cases.Combo.Type): ReadonlyArray<Fill> =>
  remote === undefined || multiselect === true
    ? []
    : [always(false, "Auto-refresh after generation"), ...(remote.refreshButton ? [always("refresh", "refresh")] : [])]

// A value type's widget saves its value, then its "control after generate"
// choice, and a choice list's filter after that.
const valueWidget = (spec: NodeSpec.InputSpec): Drawn =>
  NodeSpec.InputSpec.match(spec, {
    Int: ({ control }) => (control ? held(controlMode) : held()),
    Float: ({ control }) => (control ? held(controlMode) : held()),
    Combo: (combo) =>
      held(...refreshes(combo), ...(combo.control ? [controlMode, always("", "control_filter_list")] : [])),
    String: () => held(),
    Boolean: () => held(),
    Link: () => held(),
    DynamicCombo: () => held(),
    DynamicGroup: () => held(),
    Autogrow: () => held(),
    Dynamic: () => held(),
    Opaque: () => held()
  })

// The widgets the editor draws for an input, by the type it looks them up by:
// the one `widgetType` names, or else the input's own. A widget type the
// converter does not know, such as a custom node's, is taken to save its
// value and send it, as is one for a type whose class asks for a widget with
// `socketless`. Any other input is a socket only.
const drawnAs = (slot: NodeSpec.InputSlot): Option.Option<Drawn> => {
  if (slot.forceInput) {
    return Option.none()
  }
  const own = NodeSpec.typeOf(slot.spec)
  const type = slot.widgetType ?? own
  return Option.orElse(Record.get(editorWidgets, type), () => {
    if (type === own && NodeSpec.takesValue(slot.spec)) {
      return Option.some(valueWidget(slot.spec))
    }
    return type !== own || slot.socketless === true ? Option.some(held()) : Option.none()
  })
}

// Whether the editor draws only a widget for an input, with no socket beside
// it. A class's own `socketless` does not say so: the editor (1.61.13) gives
// such an input a socket like any other, and sends what is linked to it.
const hasNoSocket = (drawn: Option.Option<Drawn>): boolean =>
  Option.exists(drawn, ({ socketless }) => socketless === true)

// How the editor draws the inputs of a class, with its own extensions'
// widgets for some of them.
const drawnIn = (spec: NodeSpec.NodeSpec): ((slot: NodeSpec.InputSlot) => Option.Option<Drawn>) => {
  const patched = Option.getOrElse(
    Record.get(widgetsByClass, spec.classType),
    (): Readonly<Record<string, Drawn>> => ({})
  )
  return (slot) => Option.orElse(Record.get(patched, slot.name), () => drawnAs(slot))
}

// The upload button the editor adds to a class with a required choice list
// that uploads an image or a video (Comfy.UploadImage), or a required `audio`
// that uploads audio (Comfy.UploadAudio). A 3D model's buttons are Load3D's
// own.
const uploadButton = (slot: NodeSpec.InputSlot): Option.Option<Drawn> => {
  if (!slot.required || !NodeSpec.InputSpec.guards.Combo(slot.spec)) {
    return Option.none()
  }
  const { upload } = slot.spec
  return upload === "image" || upload === "video"
    ? Option.some(imageUpload)
    : upload === "audio" && slot.name === "audio"
      ? Option.some(audioUpload)
      : Option.none()
}

// The widgets the editor adds after the inputs of a class, which `input_order`
// does not list: a 3D preview, and an upload button.
const addedWidgets = (spec: NodeSpec.NodeSpec): ReadonlyArray<readonly [name: string, drawn: Drawn]> => [
  ...Array.filter(
    Record.toEntries(Option.getOrElse(Record.get(widgetsByClass, spec.classType), () => ({}))),
    ([name]) => !Array.some(spec.inputs, (slot) => slot.name === name)
  ),
  ...(Array.some(spec.inputs, (slot) => slot.name === "upload")
    ? []
    : Array.map(
        Array.take(Array.getSomes(Array.map(spec.inputs, (slot) => uploadButton(slot))), 1),
        (button) => ["upload", button] as const
      ))
]

// The input each saved widget value belongs to, or none for the entries the
// prompt never sees, such as a seed's control or a button.
type Entry = Option.Option<NodeSpec.InputSlot>

// `count` entries the prompt never sees.
const unused = (count: number): ReadonlyArray<Entry> => (count > 0 ? Array.replicate(Option.none(), count) : [])

// What the editor starts a widget at: its default, or else the first choice, or
// zero, whatever its range is, or the type's empty value. The editor's own widget
// for a type of its own starts at the default ComfyUI gives it.
const widgetDefault = (slot: NodeSpec.InputSlot): Option.Option<unknown> =>
  NodeSpec.InputSpec.match(slot.spec, {
    Int: ({ default: value }) => Option.some(value ?? 0),
    Float: ({ default: value }) => Option.some(value ?? 0),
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
  Option.orElse(
    Option.map(savedValue(saved, index, slot.name), (value) => restoredValue(slot, value)),
    () => widgetDefault(slot)
  )

// A widget the editor draws, in the order it saves their values: an input's
// (`slot`), or, with a `name` alone, one that its extensions add after the
// class's inputs, such as an upload button, or that stays of an option. The
// editor builds a node with most of them, and makes those of the option it
// holds and of its rows as it reads its values.
interface Placed {
  readonly name: string
  readonly slot: Option.Option<NodeSpec.InputSlot>
  readonly drawn: Drawn
  readonly made: "Built" | "InOption" | "InRow"
}

/**
 * A node as the editor builds it for the values it holds: `inputs`, its
 * class's, each followed by those its DynamicCombo option or DynamicGroup rows
 * add, and `widgets`, whose values it saves, in order. `entries` is the
 * input each saved value belongs to.
 */
interface Layout {
  readonly inputs: ReadonlyArray<NodeSpec.InputSlot>
  readonly widgets: ReadonlyArray<Placed>
  readonly entries: ReadonlyArray<Entry>
}

const entriesOf = ({ drawn, slot }: Placed): ReadonlyArray<Entry> =>
  Sends.$is("Held")(drawn.sends) && Option.isSome(slot)
    ? [slot, ...unused(drawn.saves.length - 1)]
    : unused(drawn.saves.length)

// What stays of an option that a DynamicCombo held before, such as the one it
// starts with. The editor makes a node with that option, and when it reads the
// value it swaps the widgets named under the input (`format.codec`). It leaves
// those beside them, which have names of their own: a "control after generate"
// choice, a choice list's filter, a bounding box's fields. The prompt never sees
// them, but each takes a saved value, before the next input's
// (ComfyUI_frontend 1.61.13).
const leftBehind = (
  drawn: (slot: NodeSpec.InputSlot) => Option.Option<Drawn>,
  slot: NodeSpec.InputSlot,
  before: Option.Option<unknown> = widgetDefault(slot)
): ReadonlyArray<Placed> =>
  NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)
    ? Array.flatMap(NodeSpec.expandedInputs(slot, Option.getOrUndefined(before)), (input) => {
        const beside = Option.match(drawn(input), {
          onNone: () => [],
          onSome: ({ saves, sends }) => (Sends.$is("Held")(sends) ? Array.drop(saves, 1) : [])
        })
        return [
          // No input can have such a name: this one holds a value of its own.
          ...Array.map(beside, (fill, index): Placed => ({
            name: `${input.name}.${index}`,
            slot: Option.none(),
            drawn: unsent(fill),
            made: "Built"
          })),
          ...leftBehind(drawn, input)
        ]
      })
    : []

// The inputs `slots` stand for, and the widgets they draw, from position
// `start`. A DynamicCombo's value is followed by the widgets of the option it
// holds, named under it (`format.codec`), and what stays of the one it starts
// with, and a DynamicGroup's count by those of its rows (`loras.0.strength`),
// so the layout depends on the values.
const placeInputs = (
  drawn: (slot: NodeSpec.InputSlot) => Option.Option<Drawn>,
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  saved: Saved,
  start: number,
  made: Placed["made"]
): Pick<Layout, "inputs" | "widgets"> => {
  const [, placed] = Array.mapAccum(slots, start, (at, slot) => {
    const own = Option.match(drawn(slot), {
      onNone: (): ReadonlyArray<Placed> => [],
      onSome: (each) => [{ name: slot.name, slot: Option.some(slot), drawn: each, made }]
    })
    const saves = Array.reduce(own, 0, (count, widget) => count + widget.drawn.saves.length)
    const chosen =
      saves > 0
        ? Option.match(valueAt(saved, at, slot), {
            onNone: () => [],
            onSome: (value) => NodeSpec.expandedInputs(slot, value)
          })
        : []
    const within = NodeSpec.InputSpec.guards.DynamicGroup(slot.spec) ? "InRow" : "InOption"
    const nested = placeInputs(drawn, chosen, saved, at + saves, within)
    const widgets = [...own, ...nested.widgets, ...leftBehind(drawn, slot)]
    const next = at + Array.reduce(widgets, 0, (count, widget) => count + widget.drawn.saves.length)
    return [next, { inputs: [slot, ...nested.inputs], widgets }] as const
  })
  return {
    inputs: Array.flatMap(placed, ({ inputs }) => inputs),
    widgets: Array.flatMap(placed, ({ widgets }) => widgets)
  }
}

// The options of a CustomCombo, saved from position `start` on. As the editor
// loads the node, its extension adds an option each time the last one is
// given a value, so they run to the first empty one, or else end with a new
// empty one.
const comboOptions = (saved: Saved, start: number): ReadonlyArray<Placed> => {
  let count = 0
  while (
    Option.exists(savedValue(saved, start + count, comboOption(count).name), (value) => Predicate.isTruthy(value))
  ) {
    count++
  }
  return Array.makeBy(count + 1, (index): Placed => {
    const slot = comboOption(index)
    return { name: slot.name, slot: Option.some(slot), drawn: held(), made: "Built" }
  })
}

// A node of class `spec` as the editor builds it: its inputs' widgets, then
// those it adds after them.
const widgetLayout = (spec: NodeSpec.NodeSpec, saved: Saved): Layout => {
  const own = placeInputs(drawnIn(spec), spec.inputs, saved, 0, "Built")
  const placed = [
    ...own.widgets,
    ...Array.map(addedWidgets(spec), ([name, drawn]): Placed => ({ name, slot: Option.none(), drawn, made: "Built" }))
  ]
  const before = Array.flatMap(placed, (widget) => entriesOf(widget))
  const widgets = spec.classType === "CustomCombo" ? [...placed, ...comboOptions(saved, before.length)] : placed
  return { inputs: own.inputs, widgets, entries: Array.flatMap(widgets, (widget) => entriesOf(widget)) }
}

// Each widget of the layout with the value it starts at, or none when it has
// neither a saved value nor a default.
const widgetsOf = ({ entries }: Layout, saved: Saved): ReadonlyArray<Option.Option<Widget>> =>
  Array.getSomes(
    Array.map(entries, (entry, index) =>
      Option.map(entry, (slot) => Option.map(valueAt(saved, index, slot), (value): Widget => [slot, value]))
    )
  )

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

// The values a node saved, and the widgets its class draws for them.
interface Read {
  readonly saved: Saved
  readonly layout: Layout
}

const readAs = (spec: NodeSpec.NodeSpec, saved: Saved): Read => ({ saved, layout: widgetLayout(spec, saved) })

// A mark for each value that a widget saves.
const keptOf = ({ saves }: Drawn): ReadonlyArray<boolean> => Array.map(saves, () => true)

// The values that a node of class `spec` saved by position, without the empty
// places that editors before 1.16 kept among them for inputs which their class
// makes sockets (`forceInput`). Their number tells: one for each such input and
// each entry of the widgets (`migrateWidgetsValues` in litegraphUtil.ts,
// ComfyUI_frontend 1.61.13). A class whose widgets depend on their values is
// newer than those editors.
const withoutForced = (spec: NodeSpec.NodeSpec, values: ReadonlyArray<unknown>): ReadonlyArray<unknown> => {
  const drawn = drawnIn(spec)
  const kept = [
    ...Array.flatMap(spec.inputs, (slot) =>
      slot.forceInput ? [false] : Array.flatMap(Array.fromOption(drawn(slot)), (widget) => keptOf(widget))
    ),
    ...Array.flatMap(addedWidgets(spec), ([, widget]) => keptOf(widget))
  ]
  const isNewer = Array.some(spec.inputs, (slot) =>
    NodeSpec.InputSpec.isAnyOf(["DynamicCombo", "DynamicGroup"])(slot.spec)
  )
  return kept.length === values.length && !isNewer ? Array.filter(values, (_, index) => kept[index] === true) : values
}

// The editor assigns saved values to widgets by position, so a widget the
// save has no value for, such as an input the class gained since, starts at
// its default; and it skips saved values past its widgets, such as those of
// widgets an older editor drew. For a custom node's class, those are only
// taken as the editor's own when empty (`null`), as for a display widget its
// script adds: one that holds a value is a widget the converter does not
// know, which can come before others and move their values.
// With `restoreNamed`, the values a node saved by name come first; without,
// they are used only when the positions do not fit the class.
const readWidgets = (
  node: Node,
  id: string,
  spec: NodeSpec.NodeSpec,
  restoreNamed: boolean
): Result.Result<Read, Problem> => {
  const named = node.widgets_values_named
  // An editor that leaves an option to what chooses it saves names, and no
  // positions for the option.
  if (named !== undefined && (restoreNamed || Array.some(spec.inputs, (slot) => leaves(node, slot)))) {
    return Result.succeed(readAs(spec, Saved.ByName({ values: named })))
  }
  return Result.match(positional(node.widgets_values), {
    onFailure: (keyed) => Result.succeed(readAs(spec, Saved.ByName({ values: named ?? keyed }))),
    onSuccess: (list) => {
      const values = withoutForced(spec, list)
      const read = readAs(spec, Saved.ByPosition({ values }))
      const past = Array.drop(values, read.layout.entries.length)
      if (
        Array.every(widgetsOf(read.layout, read.saved), (widget) => Option.isSome(widget)) &&
        (shipsWithComfyUI(spec) || Array.every(past, (value) => value === null))
      ) {
        return Result.succeed(read)
      }
      return named === undefined
        ? Result.fail(
            Problem.cases.WidgetsMismatch.make({
              nodeId: id,
              classType: spec.classType,
              expected: read.layout.entries.length,
              actual: values.length
            })
          )
        : Result.succeed(readAs(spec, Saved.ByName({ values: named })))
    }
  })
}

// The widgets of a node with the values they start at. One it has no value
// for starts at its default, or is left out when it has none.
const widgetValues = (
  node: Node,
  id: string,
  spec: NodeSpec.NodeSpec,
  restoreNamed: boolean
): Result.Result<ReadonlyArray<Widget>, Problem> =>
  Result.map(readWidgets(node, id, spec, restoreNamed), ({ layout, saved }) => Array.getSomes(widgetsOf(layout, saved)))

/**
 * A widget the editor shows on a node.
 *
 * - `name`: what the editor calls it: the name of the input it sets, but for
 *   the widgets the editor adds, such as `control_after_generate` after a seed
 *   or `upload` for an upload button. A node can have several of one name,
 *   which `widgets_values_named` numbers (`control_after_generate#1`).
 * - `value`: the value it holds, the one the node saved or else its default;
 *   none when it has neither.
 * - `node`: the node that has it. A subgraph instance shows widgets of the
 *   nodes inside, but a DynamicCombo it shows is its own, and so is what comes
 *   with the option it holds.
 * - `input`: the input of that node it sets, none for a widget the editor adds.
 *   That of a CustomCombo's choice has the options that its node was given.
 * - `label`: what the workflow calls it, when someone renamed it there. The
 *   editor otherwise shows the label its class gives (`InputSlot.display`),
 *   or else its name.
 * - `control`: what the editor does to its value after each run, for one with
 *   a "control after generate". A subgraph instance shows no widget for the
 *   control itself, so this is the only place that says what its seeds do.
 *
 * @since 0.0.5
 * @category widgets
 */
export interface NodeWidget {
  readonly name: string
  readonly node: Node
  readonly value: Option.Option<unknown>
  readonly input: Option.Option<NodeSpec.InputSlot>
  readonly label: Option.Option<string>
  readonly control: Option.Option<string>
}

const controlName = "control_after_generate"

// Gives each name out once: as it is, or else with the first number that is
// free after `mark` (`seed_1`, `seed_2`, ...).
const numbering = (mark: string, names: ReadonlyArray<string> = []) => {
  const taken = new Set(names)
  const counts = new Map<string, number>()
  return (name: string): string => {
    let count = counts.get(name) ?? 0
    let free = count === 0 ? name : `${name}${mark}${count}`
    while (taken.has(free)) {
      count++
      free = `${name}${mark}${count}`
    }
    counts.set(name, count)
    taken.add(free)
    return free
  }
}

// What the editor calls the widget that saves this entry of an input's.
const calledIn = (fill: Fill, input: string): string =>
  Fill.$match(fill, {
    Holding: () => input,
    Always: ({ name }) => name ?? input,
    Control: () => controlName,
    BoxField: ({ field }) => field
  })

// The names that `widgets_values_named` has for the entries of each widget. The
// editor numbers those after the first of one name in the order it makes them:
// first all it builds the node with, then those of the options the node holds.
// In a row, it numbers those beside an input under it (`loras.0.seed.0`).
const savedNames = (widgets: ReadonlyArray<Placed>): ReadonlyMap<Placed, ReadonlyArray<string>> => {
  const numbered = numbering("#")
  const [built, later] = Array.partition(widgets, (widget) =>
    widget.made === "InOption" ? Result.fail(widget) : Result.succeed(widget)
  )
  return new Map(
    Array.map([...built, ...later], (widget) => [
      widget,
      Array.map(widget.drawn.saves, (fill, index) =>
        widget.made === "InRow" && index > 0 ? `${widget.name}.${index - 1}` : numbered(calledIn(fill, widget.name))
      )
    ])
  )
}

// What one widget saves: for each entry, what the editor calls its widget, the
// name it is saved under, and the value saved there or else what it starts with.
interface SavedEntry {
  readonly holds: boolean
  readonly called: string
  readonly savedAs: string
  readonly value: Option.Option<unknown>
}

// The entries of each widget of a node, in the order it saves them.
const savedEntries = ({ layout, saved }: Read): ReadonlyArray<readonly [Placed, ReadonlyArray<SavedEntry>]> => {
  const names = savedNames(layout.widgets)
  const [, entries] = Array.mapAccum(layout.widgets, 0, (start, placed) => {
    const { drawn, name, slot } = placed
    const holds = Option.match(slot, {
      onNone: () => savedValue(saved, start, name),
      onSome: (each) => valueAt(saved, start, each)
    })
    const own = Array.map(Array.zip(drawn.saves, names.get(placed) ?? []), ([fill, savedAs], index): SavedEntry => ({
      holds: Fill.$is("Holding")(fill),
      called: calledIn(fill, name),
      savedAs,
      value: Fill.$is("Holding")(fill)
        ? holds
        : Option.orElse(savedValue(saved, start + index, savedAs), () =>
            Option.some(filled(fill, Option.getOrUndefined(holds), startsIn(slot)))
          )
    }))
    return [start + drawn.saves.length, [placed, own] as const] as const
  })
  return entries
}

// The widgets of a node: one for each value it saves, and one for each that
// saves none, such as an audio player.
const namedWidgets = (node: Node, read: Read): ReadonlyArray<NodeWidget> => {
  const widgets = Array.map(savedEntries(read), ([{ name, slot }, saved]) => {
    const widget = (called: string, value: Option.Option<unknown>): NodeWidget => ({
      name: called,
      node,
      value,
      input: called === name ? slot : Option.none(),
      label: Option.none(),
      control: Option.none()
    })
    const entries = Array.map(saved, ({ called, value }) => widget(called, value))
    const control = Option.filter(
      Option.flatMap(
        Array.findFirst(entries, (entry) => entry.name === controlName),
        ({ value }) => value
      ),
      (value) => Predicate.isString(value)
    )
    return Array.isReadonlyArrayNonEmpty(entries)
      ? Array.map(entries, (entry) => (Option.isSome(entry.input) ? { ...entry, control } : entry))
      : [widget(name, Option.none())]
  })
  return node.type === "CustomCombo" ? withOwnOptions(Array.flatten(widgets)) : Array.flatten(widgets)
}

// The widgets of a CustomCombo. Its class has no options for its choice: they
// are what its other widgets hold (`customWidgets.ts`).
const withOwnOptions = (widgets: ReadonlyArray<NodeWidget>): ReadonlyArray<NodeWidget> => {
  const options = Array.getSomes(
    Array.map(widgets, ({ name, value }) =>
      EditorInputs.isCustomComboOption(name) ? Option.flatMap(value, (option) => decodeLabel(option)) : Option.none()
    )
  )
  return Array.map(widgets, (widget) => ({
    ...widget,
    input: Option.map(widget.input, (slot) =>
      NodeSpec.InputSpec.guards.Combo(slot.spec) ? { ...slot, spec: { ...slot.spec, options } } : slot
    )
  }))
}

// The mode the "control after generate" widget of an input starts in.
const startsIn = (slot: Option.Option<NodeSpec.InputSlot>): NodeSpec.ControlMode =>
  Option.getOrElse(
    Option.flatMap(slot, ({ spec }) =>
      NodeSpec.InputSpec.guards.Int(spec) ? Option.fromUndefinedOr(spec.controlMode) : Option.none()
    ),
    () => "randomize"
  )

// What decides which widgets a node has and the values they hold.
interface Reading {
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly virtual: Readonly<Record<string, VirtualNode>>
  // `NamedValuesRestore`.
  readonly restoreNamed: boolean
}

const readingWith = Effect.fnUntraced(function* (
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<Reading> {
  return { specs, virtual: yield* VirtualNodes, restoreNamed: yield* NamedValuesRestore }
})

// The class of a node, when it is known and not the editor's own.
const classOf = ({ type }: Node, { specs, virtual }: Reading): Option.Option<NodeSpec.NodeSpec> =>
  Record.has(virtual, type) ? Option.none() : Record.get(specs, type)

// A node, other than a subgraph's, whose class is known and fits the values it
// saved.
const readOn = (node: Node, reading: Reading): Option.Option<Read> =>
  Option.flatMap(classOf(node, reading), (spec) =>
    Result.getSuccess(readWidgets(node, `${node.id}`, spec, reading.restoreNamed))
  )

// The widgets of such a node.
const widgetsOn = (node: Node, reading: Reading): Option.Option<ReadonlyArray<NodeWidget>> =>
  Option.map(readOn(node, reading), (read) => shownWidgets(node, read))

const isLinked = ({ link }: InputSlot): boolean => Predicate.isNotNullish(link)

// The kinds of input that a subgraph's node can have in the place of a node in
// the subgraph.
const isUnfolding = NodeSpec.InputSpec.isAnyOf(["DynamicCombo", "Autogrow"])

// Whether a node leaves what comes with one of its inputs to what feeds that: a
// DynamicCombo whose choice is linked has no inputs of its option, unless one of
// them is linked too, and a list that is linked has no items.
const leaves = ({ inputs = [] }: Node, { name, spec }: NodeSpec.InputSlot): boolean =>
  isUnfolding(spec) &&
  Array.some(inputs, (input) => input.name === name && isLinked(input)) &&
  (NodeSpec.InputSpec.guards.Autogrow(spec) ||
    !Array.some(inputs, (input) => isUnder(input.name, name) && isLinked(input)))

// The widgets of a node, but for those of an option that it leaves to what
// chooses it. Those that stay beside them set no input, such as a "control after
// generate".
const shownWidgets = (node: Node, read: Read): ReadonlyArray<NodeWidget> => {
  const left = Array.filter(read.layout.inputs, (slot) => leaves(node, slot))
  return Array.map(
    Array.filter(
      namedWidgets(node, read),
      ({ input, name }) => Option.isNone(input) || !Array.some(left, (slot) => isUnder(name, slot.name))
    ),
    (widget) => ({ ...widget, label: renamed(node.inputs, widget.name) })
  )
}

// A node without the inputs that the editor takes off it once it has opened a
// file: those of an option that a DynamicCombo does not hold, those that it
// leaves to what feeds it, and those that are beside a widget, by what they say,
// which the node does not have (`Comfy.WidgetInputs`). The script of a custom
// node can make widgets that its class does not tell of, so such an input stays
// there, unless it is of a DynamicGroup's row. Of several in a row the editor
// overlooks every second, which is not done here.
const withoutGone = (reading: Reading, node: Node): Node => {
  const spec = classOf(node, reading)
  const declared = new Set(Array.map(Option.isSome(spec) ? spec.value.inputs : [], ({ name }) => name))
  const saved = node.inputs ?? []
  if (Option.isNone(spec) || Array.every(saved, ({ name }) => declared.has(name))) {
    return node
  }
  return Option.match(readOn(node, reading), {
    onNone: () => node,
    onSome: (read) => {
      const { inputs } = read.layout
      const names = new Set(Array.map(inputs, ({ name }) => name))
      const widgetNames = new Set(Array.map(namedWidgets(node, read), ({ name }) => name))
      const left = Array.filter(inputs, (slot) => leaves(node, slot))
      const isGone = (input: InputSlot): boolean => {
        if (Array.some(left, (slot) => isUnder(input.name, slot.name))) {
          return true
        }
        const lacksWidget = Option.exists(widgetOf(input), (name) => !widgetNames.has(name))
        // The innermost comes last.
        const within = Array.findLast(inputs, (slot) => isUnder(input.name, slot.name))
        return (
          !names.has(input.name) &&
          Option.match(within, {
            onNone: () => lacksWidget && shipsWithComfyUI(spec.value),
            onSome: (slot) =>
              NodeSpec.InputSpec.guards.DynamicCombo(slot.spec) ||
              (lacksWidget && NodeSpec.InputSpec.guards.DynamicGroup(slot.spec))
          })
        )
      }
      return { ...node, inputs: Array.filter(saved, (input) => declared.has(input.name) || !isGone(input)) }
    }
  })
}

// -----------------------------------------------------------------------------
// Subgraph nodes
// -----------------------------------------------------------------------------

// Each subgraph after those that it has nodes of, in the order that the editor
// opens them. Those that are in themselves come last.
const innermostFirst = (subgraphs: ReadonlyArray<Subgraph>): ReadonlyArray<Subgraph> => {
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
interface InnerWidget {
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
interface OpenInput {
  readonly slot: SubgraphSlot
  readonly shows: Option.Option<InnerWidget>
  readonly unfolds: Option.Option<Unfolding>
}

// A subgraph as far as it is opened.
interface Opening {
  readonly subgraph: Subgraph
  readonly inputs: ReadonlyArray<OpenInput>
}

type Openings = ReadonlyMap<string, Opening>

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

const openInputs = (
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
const withSockets = (open: Openings, { links = [], nodes }: SavedGraph) =>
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
const unfoldedWidgets = (node: Node, unfolding: Unfolding): ReadonlyArray<NodeWidget> =>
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
const entered = (reading: Reading, open: Openings, graph: SavedGraph) => {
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

const reopened = (reading: Reading, open: Openings, saved: Subgraph): Opening => {
  const subgraph = linkedTo(saved, entered(reading, open, saved))
  return { subgraph, inputs: openInputs(reading, open, subgraph) }
}

// The editor puts the inputs that show a widget after those that show none.
const inOrder = ({ inputs, subgraph }: Opening): Opening => {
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
const decodeSetAside = Schema.decodeUnknownOption(Schema.Union([SetAside, Schema.fromJsonString(SetAside)]))

const encodeSetAside = Schema.encodeOption(Schema.fromJsonString(SetAside))

const quarantine = "proxyWidgetErrorQuarantine"

const propertiesOf = (node: Node): Readonly<Record<string, unknown>> =>
  Option.getOrElse(decodeKeyed(node["properties"]), () => ({}))

// Whether the names that a subgraph's node saved count, rather than the places
// of its values.
const readsNames = (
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
const valuesOf = (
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

const listedOn = (node: Node): ReadonlyArray<Listed> => {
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

// The inputs that the widgets of a node set, when its class is known: the type of
// each, by its name.
const typesOn = (node: Node, reading: Reading): Option.Option<ReadonlyMap<string, string>> =>
  Option.map(
    widgetsOn(node, reading),
    (widgets) =>
      new Map(
        Array.flatMap(widgets, ({ input, name }) =>
          Array.map(Array.fromOption(input), (slot) => [name, NodeSpec.socketType(slot)] as const)
        )
      )
  )

/**
 * A subgraph with inputs for the widgets that an older editor listed on one of
 * its nodes, and the values of that node for its inputs, by their names
 * (`given`, and in `places` where each is in its list), as the editor opens them (`flushProxyWidgetMigration`,
 * ComfyUI_frontend 1.61.13). All nodes of the subgraph have the new inputs.
 *
 * - A widget that an input shows already only gives that input its value.
 * - Any other gets an input at the end, which feeds it in place of what did.
 * - A PrimitiveNode's comes after all those, and gets one input for all the
 *   widgets that the node still feeds.
 * - One that is not there, or that no link can feed, is left out, and so is a
 *   PrimitiveNode's that feeds an output of the subgraph too.
 *
 */
const adopt = (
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
  const known = new Map<Node, Option.Option<ReadonlyMap<string, string>>>()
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
    const types = known.get(node) ?? typesOn(node, reading)
    known.set(node, types)
    const sockets = socketsIn(node)
    const own = Array.findFirstIndex(sockets, (input) => Option.contains(widgetOf(input), name))
    return Option.match(types, {
      onNone: () => own,
      onSome: (each) =>
        Option.map(Option.fromUndefinedOr(each.get(name)), (type) =>
          Option.getOrElse(own, () => sockets.push({ name, type, widget: { name }, link: null }) - 1)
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
    const fitsAll = Array.every(into, ([target, slot]) => {
      const own = typeName(Option.getOrUndefined(Array.get(socketsIn(target), slot))?.type)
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
type Places = ReadonlyMap<string, number>

// The place of each value in the list, as `valuesOf` reads it. When the names
// count, a list as long is in their order.
const placesOf = (inputs: ReadonlyArray<OpenInput>, node: Node, restoreNamed: boolean): Places => {
  const { widgets_values: placed, widgets_values_named: named } = node
  const names =
    named !== undefined &&
    readsNames(inputs, node, restoreNamed) &&
    isList(placed) &&
    placed.length === Record.size(named)
      ? Record.keys(named)
      : Array.filterMap(inputs, ({ shows, slot }) =>
          Option.isSome(shows) ? Result.succeed(slot.name) : Result.failVoid
        )
  return new Map(Array.map(names, (name, index) => [name, index] as const))
}

// A workflow with settled ids and links, and its subgraphs' nodes as the editor
// opens them.
const withOpenNodes = (editor: EditorWorkflow, reading: Reading): EditorWorkflow => openNodes(editor, reading).editor

// The same, with the places of the values of each subgraph's node, by its id.
const openNodes = (
  editor: EditorWorkflow,
  reading: Reading
): { readonly editor: EditorWorkflow; readonly places: ReadonlyMap<string, Places> } => {
  const places = new Map<string, Places>()
  const subgraphs = editor.definitions?.subgraphs ?? []
  const order = innermostFirst(subgraphs)
  const open = new Map<string, Opening>()
  // All nodes of a graph have their values before any list is worked off, in the
  // order of the nodes. One can give a subgraph inputs that the next one uses.
  const enter = (graph: SavedGraph) => {
    const { links, nodes: placed } = withSockets(open, graph)
    const valued = Array.map(placed, (saved): Node => {
      const { widgets_values: _, ...node } = saved
      const opening = open.get(saved.type)
      return opening === undefined
        ? saved
        : { ...node, widgets_values_named: valuesOf(opening.inputs, saved, reading.restoreNamed) }
    })
    const nodes = Array.map(Array.zip(placed, valued), ([saved, node]): Node => {
      const opening = open.get(node.type)
      if (opening === undefined) {
        return node
      }
      const own = placesOf(opening.inputs, saved, reading.restoreNamed)
      const listed = listedOn(saved)
      places.set(`${node.id}`, own)
      if (!Array.isReadonlyArrayNonEmpty(listed)) {
        return node
      }
      const adopted = adopt(reading, open, opening.subgraph, listed)
      open.set(node.type, adopted.opening)
      places.set(`${node.id}`, new Map([...own, ...adopted.places]))
      return {
        ...node,
        properties: Record.remove(propertiesOf(node), "proxyWidgets"),
        widgets_values_named: { ...node.widgets_values_named, ...adopted.given }
      }
    })
    return entered(reading, open, { nodes, links })
  }
  for (const saved of order) {
    const subgraph = linkedTo(saved, enter(saved))
    open.set(saved.id, { subgraph, inputs: openInputs(reading, open, subgraph) })
  }
  const root = enter(editor)
  // A subgraph can have got inputs after nodes of it were opened.
  const done = new Map<string, Opening>()
  for (const { id } of order) {
    const opening = open.get(id)
    if (opening !== undefined) {
      done.set(id, inOrder(reopened(reading, done, opening.subgraph)))
    }
  }
  const opened = {
    ...editor,
    ...entered(reading, done, root),
    definitions: {
      ...editor.definitions,
      subgraphs: Array.map(subgraphs, (saved) => done.get(saved.id)?.subgraph ?? saved)
    }
  }
  return { editor: opened, places }
}

/**
 * A workflow as the editor opens it (`LGraph.configure`, ComfyUI_frontend
 * 1.61.13), with the `NodeSpec`s of its classes (`classTypes` lists them). This
 * settles what a file can leave open, or says in the way of an older editor:
 *
 * - Each node has an id of its own, those in subgraphs too. The first node of
 *   an id keeps it, the root graph's before those in subgraphs, and any other
 *   gets the next that is free. In a subgraph's definition only the first is
 *   left.
 * - The list of links decides what is linked. An input names a link only when
 *   that ends there, and an output names those that start there. One link at
 *   most ends at an input, or at an output of a subgraph. One that no input
 *   names ends at the input of a subgraph's node that its slot number counts
 *   to. It does at one of any other node too when the editor opens it, but here
 *   it is only left in the list.
 * - A node of a known class has no input of an option that it does not hold, nor
 *   one for a widget that one of ComfyUI's classes does not have, or no longer.
 *   A link to one goes with it. A custom node's script can make a widget, so
 *   there an input for one that its class lacks stays.
 * - The subgraphs are all in one list, those defined inside others too, and
 *   only the first of an id. The inputs that show a widget come after those
 *   that show none.
 * - A subgraph's node has the inputs of the subgraph, in the same order, and its
 *   values by their names (`widgets_values_named`). After one that feeds a
 *   DynamicCombo, or a list that grows, come those of the option that the
 *   subgraph's node holds, or of its list.
 * - The widgets of inner nodes that an older editor listed on a subgraph's node
 *   (`proxyWidgets`) are fed by inputs of the subgraph, which every node of it
 *   has. A class that is not in `specs` has the widgets that its node saved an
 *   input for.
 *
 * `widgets` and `toApi` read a workflow like this, and `pick` goes by the same
 * ids. It is made to be read rather than saved: the inputs that it adds to a
 * subgraph have no ids of their own. To normalize it again changes nothing.
 *
 * **Example** (Opening a workflow with two nodes of one id)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const nodes = [{ id: 3, type: "LoadImage" }, { id: 3, type: "SaveImage" }]
 * const editor = Effect.runSync(EditorWorkflow.decode({ last_node_id: 7, nodes }))
 * const opened = Effect.runSync(EditorWorkflow.normalize(editor, {}))
 *
 * Array.map(opened.nodes, ({ id }) => id) // => [3, 8]
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const normalize = Effect.fnUntraced(function* (
  editor: EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<EditorWorkflow> {
  return withOpenNodes(settled(editor), yield* readingWith(specs))
})

/**
 * The widgets each node of the root graph shows, by the node's id and in the
 * order the editor draws them, with the `NodeSpec`s of its classes
 * (`classTypes` lists them). A subgraph instance shows the widgets of its
 * inner nodes that its inputs feed, under the inputs' names, and after a
 * DynamicCombo those of the option it holds itself. Values are read
 * as `toApi` reads them (see `NamedValuesRestore`), but nothing is rewritten
 * for a prompt.
 *
 * A node is left out when its widgets are not known: its class is not in
 * `specs` or is the editor's own (a `Note`, a `PrimitiveNode`), or it saved
 * values that do not fit its class.
 *
 * **Example** (Listing what a sampler shows)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const widgets = Effect.runSync(EditorWorkflow.widgets(editor, specs))
 *
 * Array.map(widgets["3"] ?? [], (widget) => widget.name) // => ["seed", "control_after_generate", "steps", "cfg", "sampler_name", "scheduler", "denoise"]
 * ```
 *
 * @since 0.0.5
 * @category widgets
 */
export const widgets = Effect.fnUntraced(function* (
  editor: EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<Record<string, ReadonlyArray<NodeWidget>>> {
  const reading = yield* readingWith(specs)
  const { definitions, root } = load(withOpenNodes(settled(editor), reading), reading)
  // The widgets that a node has of its own. On a subgraph's node those are what
  // comes with an option or a list that unfolds there.
  const own = (node: Node): Option.Option<ReadonlyArray<NodeWidget>> =>
    Option.match(Option.fromUndefinedOr(definitions.get(node.type)), {
      onNone: () => widgetsOn(node, reading),
      onSome: ({ inputs }) =>
        Option.some(
          Array.flatten(
            Array.getSomes(
              Array.map(inputs, ({ unfolds }) => Option.map(unfolds, (each) => unfoldedWidgets(node, each)))
            )
          )
        )
    })
  const promoted = (definition: Definition, node: Node): ReadonlyArray<NodeWidget> => {
    const shown = Array.flatMap(definition.inputs, ({ slot: input, unfolds }, slot): ReadonlyArray<NodeWidget> => {
      const label = Option.orElse(renamed(node.inputs, input.name), () => decodeLabel(input["label"]))
      if (Option.isSome(unfolds)) {
        return Array.map(unfoldedWidgets(node, unfolds.value), (widget) =>
          widget.name === input.name ? { ...widget, label } : widget
        )
      }
      return Option.match(shownAt(definition, node, slot), {
        onNone: () => [],
        onSome: ({ from, saved }) => {
          const widgetsThere = own(from.node)
          const inner = Option.flatMap(widgetsThere, (each) =>
            Array.findFirst(each, (widget) => widget.name === from.widget)
          )
          // The class of the node has no such widget any more.
          return Option.isSome(widgetsThere) && Option.isNone(inner)
            ? []
            : [
                {
                  name: input.name,
                  node: from.node,
                  value: Option.orElse(
                    Option.map(saved, ({ value }) => value),
                    () => Option.flatMap(inner, (each) => each.value)
                  ),
                  input: Option.flatMap(inner, (each) => each.input),
                  label,
                  control: Option.flatMap(inner, (each) => each.control)
                }
              ]
        }
      })
    })
    // The editor puts those that have no input beside them last.
    const names = new Set(Array.map(node.inputs ?? [], ({ name }) => name))
    return Array.flatten(
      Array.partition(shown, (widget) => (names.has(widget.name) ? Result.succeed(widget) : Result.fail(widget)))
    )
  }
  return Record.fromEntries(
    Array.filterMap(root.nodes, (node) => {
      const definition = definitions.get(node.type)
      return Result.fromOption(
        Option.map(
          definition === undefined ? widgetsOn(node, reading) : Option.some(promoted(definition, node)),
          (each) => [`${node.id}`, each] as const
        ),
        () => undefined
      )
    })
  )
})

const decodeLabel = Schema.decodeUnknownOption(Schema.NonEmptyString)

// The label a workflow has for the widget of this name, which it keeps on the
// input beside it.
const renamed = (inputs: ReadonlyArray<InputSlot> | undefined, name: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(inputs ?? [], (input) =>
      Option.exists(decodeWidgetName(input.widget), (widget) => widget.name === name)
    ),
    (input) => decodeLabel(input["label"])
  )

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

// A list would read as a link; ComfyUI unwraps `__value__`.
const wrapList = (value: unknown): unknown => (Array.isArray(value) ? { __value__: value } : value)

const decodeWrapped = Schema.decodeUnknownOption(Schema.Struct({ __value__: Schema.Array(Schema.Unknown) }))

// The list a prompt holds as `{ "__value__": [...] }`, as a widget holds it.
// An object with other keys as well is no wrapped list, and is held as it is.
const unwrapList = (value: unknown): unknown =>
  Predicate.isObject(value) && Record.size(value) === 1
    ? Option.match(decodeWrapped(value), { onNone: () => value, onSome: ({ __value__: list }) => list })
    : value

const decodeCurve = Schema.decodeUnknownOption(
  Schema.Struct({ __type__: Schema.Literal("CURVE"), __value__: Schema.Unknown })
)

// The curve a prompt holds as `{ "__type__": "CURVE", "__value__": {...} }`,
// as a widget holds it. The editor wraps a curve again when it queues, and
// ComfyUI unwraps `__value__` once.
const unwrapCurve = (value: unknown): unknown =>
  Option.match(decodeCurve(value), { onNone: () => value, onSome: ({ __value__: curve }) => curve })

const comments = /\/\*[\s\S]*?\*\/|\/\/.*/g
const escapes = /\\([{}|])/g

// Expands every `{...}` in `text` (already without comments), then unescapes
// `\{`, `\}` and `\|`. Each chosen option goes through this again, so an
// escape inside `{...}` loses a backslash once per level, as in the editor,
// which calls `processDynamicPrompt` on the option it picks.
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
  return Option.some(String.replace(result, escapes, "$1"))
}

// The text the editor sends for a dynamic prompt (`processDynamicPrompt` in
// ComfyUI_frontend 1.59.6): without its comments, each `{...}` replaced by its
// option, and `\{`, `\}` and `\|` unescaped at each level. None when the
// options of a `{a|b}` give different texts, as the editor picks one of them
// at random.
const dynamicPrompt = (input: string): Option.Option<string> => expandPrompt(String.replace(input, comments, ""))

const promptSyntax: ReadonlyArray<string> = ["{", "}", "|"]

// The dynamic prompt the editor sends as `text`, the reverse of
// `dynamicPrompt`: `{`, `}` and `|` escaped, and each `/` written as the
// one-option choice `{/}` (`{\/}` after a backslash), so that no `//` or `/*`
// starts a comment. The editor keeps a backslash with the character after it,
// then unescapes `\{`, `\}` and `\|`: it sends `\}` for `\\}`, and `\|` for
// `\\|`, but `\\{` starts a choice, so it can send no backslash before a `{`,
// nor one at the end: none for such a text.
const escapePrompt = (text: string): Option.Option<string> => {
  const chars = String.split(text, "")
  let escaped = ""
  let at = 0
  while (at < chars.length) {
    const char = Option.getOrElse(Array.get(chars, at), () => "")
    if (char === "\\") {
      const next = Array.get(chars, at + 1)
      if (Option.isNone(next) || next.value === "{") {
        return Option.none()
      }
      escaped +=
        next.value === "/"
          ? "{\\/}"
          : Array.contains(promptSyntax, next.value)
            ? `\\\\${next.value}`
            : `\\${next.value}`
      at += 2
    } else {
      escaped += Array.contains(promptSyntax, char) ? `\\${char}` : char === "/" ? "{/}" : char
      at++
    }
  }
  return Option.some(escaped)
}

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

// The value the widget of input `slot` holds for the editor to send `value`
// (as a prompt holds it, a list wrapped), the reverse of `queued`: a list
// unwrapped, and a dynamic prompt escaped. Or why the editor cannot send it.
const holdingFor = (classType: string, slot: NodeSpec.InputSlot, value: unknown): Result.Result<unknown, string> => {
  const unwrapped = unwrapList(value)
  const saved =
    Predicate.isString(unwrapped) && NodeSpec.InputSpec.guards.String(slot.spec) && slot.spec.dynamicPrompts
      ? Result.fromOption(
          escapePrompt(unwrapped),
          () =>
            "the editor rewrites dynamic prompts when it queues, and cannot send a backslash before {, nor one at the end"
        )
      : Result.succeed(unwrapped)
  return Result.flatMap(saved, (holds) =>
    Result.flatMap(queued(classType, slot, holds), (sent) =>
      Equal.equals(wrapList(sent), value)
        ? Result.succeed(holds)
        : Result.fail("the editor would send something else for any value its widget can hold")
    )
  )
}

// -----------------------------------------------------------------------------
// Converting
// -----------------------------------------------------------------------------

type ApiInput = readonly [name: string, value: unknown]

const slotType = (input: InputSlot, slot: NodeSpec.InputSlot): string =>
  Predicate.isString(input.type) ? input.type : NodeSpec.socketType(slot)

// What feeds `input` of a node, which has this type. A PrimitiveNode's value
// goes into the input's widget, so an input with none, a socket, takes nothing
// from it.
const feedingInput = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  input: InputSlot,
  index: number,
  type: string
): Source => {
  const source = feeding(conversion, vertex, index, soughtType(conversion, vertex, index, type), HashSet.empty())
  return Source.$is("Value")(source) && Option.isNone(widgetOf(input)) ? noSource : source
}

// The values a custom node saved by name for widgets that its class does not
// tell of, which its script makes: the rows of a list of LoRAs (`lora_1`), the
// settings of a video format (`crf`). The editor sends each widget by its name,
// whatever the class declares, and the class may take any name; ComfyUI
// ignores what it does not take.
const scriptValues = (spec: NodeSpec.NodeSpec, { layout, saved }: Read): ReadonlyArray<ApiInput> => {
  if (shipsWithComfyUI(spec) || !Saved.$is("ByName")(saved)) {
    return []
  }
  const known = HashSet.fromIterable([
    ...Array.map(layout.inputs, ({ name }) => name),
    ...Array.flatten(Array.fromIterable(savedNames(layout.widgets).values()))
  ])
  return Array.filterMap(Record.toEntries(saved.values), ([name, value]) =>
    HashSet.has(known, name) || Array.some(spec.inputs, (slot) => isUnder(name, slot.name))
      ? Result.failVoid
      : Result.succeed([name, wrapList(value)] as const)
  )
}

// One real node, with its inputs resolved.
const convertNode = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  { id, node }: Data.TaggedEnum.Value<Vertex, "Node">,
  spec: NodeSpec.NodeSpec
): Result.Result<readonly [string, ApiNode], Array.NonEmptyReadonlyArray<Problem>> => {
  const valued = readWidgets(node, id, spec, conversion.restoreNamed)
  const reads = Array.fromOption(Result.getSuccess(valued))
  const saved = Array.flatMap(reads, (values) => Array.getSomes(widgetsOf(values.layout, values.saved)))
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
  const sourceOf = (input: InputSlot, index: number, type: string): Source =>
    feedingInput(conversion, vertex, input, index, type)
  const value = (slot: NodeSpec.InputSlot, raw: unknown): Result.Result<unknown, Problem> =>
    Result.mapBoth(queued(spec.classType, slot, raw), {
      onSuccess: (sent) => wrapList(sent),
      onFailure: (reason) => Problem.cases.QueueTimeValue.make({ nodeId: id, input: slot.name, reason })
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
        Value: ({ found }) => Option.some(read(found.value)),
        Promoted: ({ found }) => Option.some(Result.succeed(wrapList(found.value))),
        Nothing: () => otherwise(),
        Failed: ({ reason }) =>
          Option.some(Result.fail(Problem.cases.Unresolved.make({ nodeId: id, input: name, reason })))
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
        Option.some(Result.fail(Problem.cases.QueueTimeValue.make({ nodeId: id, input: name, reason })))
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
          onSome: ([input, index]) => sourceOf(input, index, slotType(input, slot))
        }),
        (given) => value(slot, restoredValue(slot, given)),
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
              sourceOf(input, index, typeName(input.type)),
              (given) => Result.succeed(wrapList(given)),
              () => Option.none()
            ),
            (result) => [input.name, result] as const
          )
    )
  )
  const fed = new Set(Array.map(dynamic, ([name]) => name))
  // The DynamicCombos that the subgraph's node around chooses for. It has the
  // inputs of the option as well, which are among `dynamic`.
  const chosenOutside = Array.filterMap(saved, ([slot]) => {
    const [input, index] = inputsByName.get(slot.name) ?? []
    return input !== undefined &&
      index !== undefined &&
      leaves(node, slot) &&
      isFromSubgraph(conversion, vertex, index) &&
      !Source.$is("Nothing")(sourceOf(input, index, slotType(input, slot)))
      ? Result.succeed(slot.name)
      : Result.failVoid
  })
  // The widgets of the options the DynamicCombos hold and of the rows the
  // DynamicGroups hold, unless a link feeds them.
  const optionWidgets = Array.filterMap(saved, ([slot, raw]) =>
    declaredNames.has(slot.name) || fed.has(slot.name) || Array.some(chosenOutside, (name) => isUnder(slot.name, name))
      ? Result.failVoid
      : Result.succeed(Result.map(value(slot, raw), (resolved): ApiInput => [slot.name, resolved]))
  )
  const [resolved, unresolved] = Array.separate([
    ...inputs,
    ...addedInputs,
    ...Array.map(dynamic, ([, result]) => result),
    ...optionWidgets
  ])
  // A link that feeds one of the script's widgets counts, not its value.
  const sent = Record.fromEntries([...Array.flatMap(reads, (values) => scriptValues(spec, values)), ...resolved])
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
    [...Array.fromOption(Result.getFailure(valued)), ...unresolved]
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
                Result.fail(Array.of(Problem.cases.UnknownNodeClass.make({ nodeId: id, classType: node.type }))),
              onSome: (spec) => convertNode(conversion, vertex, found, spec)
            })
          )
        }
      })
    )
  )
  return orProblems(Record.fromEntries(nodes), Array.flatten(problems))
}

const groupNodePrefixes = ["workflow>", "workflow/"]

const isGroupNodeType = (type: string) => Array.some(groupNodePrefixes, (prefix) => String.startsWith(type, prefix))

// The types that a node made of this group node can have.
const groupNodeTypes = (name: string): ReadonlyArray<string> =>
  Array.map(groupNodePrefixes, (prefix) => `${prefix}${name}`)

// The definitions stay in the file (`extra.groupNodes`) once no node is made of
// them, so they do not say that there is a group node.
const usesGroupNodes = ({ nodes }: EditorWorkflow): boolean => Array.some(nodes, ({ type }) => isGroupNodeType(type))

// A workflow in the API format, and what it was read from.
const convert = (editor: EditorWorkflow, reading: Reading) => {
  if (usesGroupNodes(editor)) {
    return Effect.fail(new ConversionFailed({ problems: [Problem.cases.GroupNodes.make({})] }))
  }
  const { editor: opened, places } = openNodes(settled(editor), reading)
  const result = Result.flatMap(flatten(load(opened, reading), reading.restoreNamed), (graph) => {
    const conversion: Conversion = { ...reading, graph, feeds: feedsOf(graph) }
    return Result.map(convertGraph(conversion), (api) => ({ api, conversion, places }))
  })
  return Effect.mapError(Effect.fromResult(result), (problems) => new ConversionFailed({ problems }))
}

/**
 * Converts a workflow in the editor's format to the API format, with the
 * `NodeSpec`s of its classes (`classTypes` lists them). Editor-only classes
 * are resolved by `VirtualNodes`, even where the server has a class of the
 * same name, as the editor's own class replaces the server's. Widgets saved
 * both by name and by position are read as `NamedValuesRestore` says.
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
  return (yield* convert(editor, yield* readingWith(specs))).api
})

// -----------------------------------------------------------------------------
// Writing values back
// -----------------------------------------------------------------------------

interface Holder extends Omit<Held, "value"> {
  readonly isSentAsIs: boolean
}

// The widgets that hold the value that a node sends for `input`, with what the
// node calls it: its own, or the one of the subgraph's node around it or of a
// node further in, which counts in its place and is sent as it is (`isSentAsIs`).
// A PrimitiveNode writes its value into the node's own as well.
const holdersOf = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  node: Node,
  input: string,
  slot: Option.Option<NodeSpec.InputSlot>
): ReadonlyArray<Holder> => {
  const own: Holder = { node: `${node.id}`, widget: input, isSentAsIs: false }
  const inputs = node.inputs ?? []
  return Option.match(
    Array.findFirstIndex(inputs, ({ name }) => name === input),
    {
      onNone: () => [own],
      onSome: (index) =>
        Option.match(Array.get(inputs, index), {
          onNone: () => [own],
          onSome: (socket) => {
            const type = Option.match(slot, {
              onNone: () => typeName(socket.type),
              onSome: (each) => slotType(socket, each)
            })
            return Source.$match(feedingInput(conversion, vertex, socket, index, type), {
              Nothing: () => [own],
              Value: ({ found }) => [{ ...found, isSentAsIs: false }, own],
              Promoted: ({ found }) => [{ ...found, isSentAsIs: true }],
              Output: () => [],
              Failed: () => []
            })
          }
        })
    }
  )
}

// A subgraph's node with `values` in place of those that the editor once set
// aside for its inputs, which it reads before any other (`valuesOf`).
const withSetAside = (node: Node, values: Readonly<Record<string, unknown>>): Node => {
  const properties = propertiesOf(node)
  const saved = properties[quarantine]
  return Option.match(decodeSetAside(saved), {
    onNone: () => node,
    onSome: (all) => {
      const after = Array.map(all, (each) => {
        const { hostValue, originalEntry: [id, name] } = each // prettier-ignore
        return id === "-1" && hostValue !== undefined && Record.has(values, name)
          ? { ...each, hostValue: values[name] }
          : each
      })
      const written = Predicate.isString(saved) ? Option.getOrElse(encodeSetAside(after), () => saved) : after
      return { ...node, properties: { ...properties, [quarantine]: written } }
    }
  })
}

// A node that holds `values`, by the names of its widgets, in each of the ways
// that it saved any: by name, by position, or as an object. A list that ends
// before the place of one gets what the widgets before it start with, but not that
// of a subgraph's node, which has no value of its own there.
const holdingValues = (
  saved: Node,
  values: Readonly<Record<string, unknown>>,
  reading: Reading,
  places: Places | undefined
): Node => {
  const node = places === undefined ? saved : withSetAside(saved, values)
  const { widgets_values: placed, widgets_values_named: named } = node
  const after = named === undefined ? node : { ...node, widgets_values_named: { ...named, ...values } }
  if (placed === undefined && (named !== undefined || places !== undefined)) {
    return after
  }
  return {
    ...after,
    widgets_values: Result.match(positional(placed), {
      onFailure: (keyed) => ({ ...keyed, ...values }),
      onSuccess: (inFile) => {
        const spec = classOf(node, reading)
        const list = Option.isSome(spec) ? withoutForced(spec.value, inFile) : inFile
        const entries = Array.flatMap(
          Option.isSome(spec) ? savedEntries(readAs(spec.value, Saved.ByPosition({ values: list }))) : [],
          ([, own]) => own
        )
        // When the names count, the list is in their order: the class can have
        // gained a widget between two of them since, which has no place in it, and
        // the script of a custom node can add some that its class does not tell of.
        const names = Record.keys(named ?? {})
        const isByName =
          names.length === list.length &&
          Option.exists(readOn(saved, reading), (read) => Saved.$is("ByName")(read.saved))
        const indexOf = (name: string): number | undefined => {
          if (places !== undefined) {
            const place = places.get(name)
            return place !== undefined && place < list.length ? place : undefined
          }
          if (Record.has(reading.virtual, node.type)) {
            return 0
          }
          return Option.getOrUndefined(
            isByName
              ? Array.findFirstIndex(names, (each) => each === name)
              : Array.findFirstIndex(entries, ({ called, holds }) => holds && called === name)
          )
        }
        const at = new Map(
          Array.flatMap(Record.toEntries(values), ([name, value]) => {
            const index = indexOf(name)
            return index === undefined ? [] : [[index, value] as const]
          })
        )
        const length = Array.reduce(Array.fromIterable(at.keys()), list.length, (most, index) =>
          Math.max(most, index + 1)
        )
        // `makeBy` makes one element at least.
        return length === 0
          ? []
          : Array.makeBy(length, (index) =>
              at.has(index)
                ? at.get(index)
                : index < list.length
                  ? list[index]
                  : Option.getOrNull(Option.flatMap(Array.get(entries, index), ({ value }) => value))
            )
      }
    })
  }
}

type ApiNodes = Readonly<Record<string, ApiNode>>

// The nodes that only one of two workflows in the API format has, or that are of
// another class in the other.
const otherNodes = (one: ApiNodes, other: ApiNodes): ReadonlyArray<Problem> =>
  Array.filterMap(Array.dedupe([...Record.keys(one), ...Record.keys(other)]), (nodeId) => {
    const [a, b] = Array.map([one, other], (nodes) =>
      Option.getOrUndefined(Option.map(Record.get(nodes, nodeId), (node) => node.class_type))
    )
    return a === b
      ? Result.failVoid
      : Result.succeed(
          Problem.cases.Unplaceable.make({
            nodeId,
            input: "class_type",
            reason: "the saved workflow has another node there, or none"
          })
        )
  })

// The inputs that two workflows in the API format do not send alike.
const differing = (one: ApiNodes, other: ApiNodes): ReadonlyArray<readonly [nodeId: string, input: string]> =>
  Array.flatMap(Array.dedupe([...Record.keys(one), ...Record.keys(other)]), (id) => {
    const [a, b] = Array.map([one, other], (nodes) =>
      Option.getOrElse(
        Option.map(Record.get(nodes, id), ({ inputs }) => inputs),
        (): ApiNode["inputs"] => ({})
      )
    )
    return Array.filterMap(Array.dedupe([...Record.keys(a ?? {}), ...Record.keys(b ?? {})]), (input) =>
      Equal.equals(Record.get(a ?? {}, input), Record.get(b ?? {}, input))
        ? Result.failVoid
        : Result.succeed([id, input] as const)
    )
  })

const idsIn = ({ definitions, nodes }: EditorWorkflow): ReadonlyArray<ReadonlyArray<string>> =>
  Array.map([{ nodes }, ...(definitions?.subgraphs ?? [])], (graph) => Array.map(graph.nodes, ({ id }) => `${id}`))

/**
 * The workflow with the values of `workflow`, which is what `toApi` gives for
 * it, but with other values for some inputs: a prompt, a seed that was drawn, the
 * name of an uploaded file. All else is as the file has it: its nodes' places,
 * groups, notes and links. It is what to give as
 * `extraData.extra_pnginfo.workflow`, so that a picture opens in the editor as it
 * was made.
 *
 * A value goes where `toApi` reads it: into the node's own widget, that of the
 * subgraph's node which counts in its place, or the PrimitiveNode that feeds it.
 * It fails with a `ConversionFailed` when `toApi` would not give `workflow` back:
 * when two inputs read one widget and only one of them has a new value, as in a
 * subgraph with two nodes, or when `workflow` has other nodes or links.
 *
 * **Example** (Saving a workflow with the seed that it ran with)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow, EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const { 3: sampler, ...others } = Effect.runSync(EditorWorkflow.toApi(editor, specs))
 * const ran = { ...others, 3: { ...sampler, inputs: { ...sampler.inputs, seed: 42 } } }
 *
 * const saved = Effect.runSync(EditorWorkflow.withValues(editor, ran, specs))
 * saved.nodes.find(({ id }) => id === 3).widgets_values[0] // => 42
 * ```
 *
 * @since 0.0.7
 * @category conversion
 */
export const withValues = Effect.fnUntraced(function* (
  editor: EditorWorkflow,
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<EditorWorkflow, ConversionFailed> {
  const reading = yield* readingWith(specs)
  const { api, conversion, places } = yield* convert(editor, reading)
  const others = otherNodes(workflow, api)
  if (Array.isReadonlyArrayNonEmpty(others)) {
    return yield* new ConversionFailed({ problems: others })
  }
  const changed = differing(workflow, api)
  if (!Array.isReadonlyArrayNonEmpty(changed)) {
    return editor
  }
  const vertices = new Map(
    Array.filterMap(Graph.entries(Graph.nodes(conversion.graph)), ([vertex, data]) =>
      Vertex.$is("Node")(data) ? Result.succeed([data.id, [vertex, data.node] as const] as const) : Result.failVoid
    )
  )
  const toWrite = new Map<string, Record<string, unknown>>()
  const refused = new Map<string, Problem>()
  for (const [id, input] of changed) {
    const value = Option.flatMap(Record.get(workflow, id), ({ inputs }) => Record.get(inputs, input))
    const [vertex, node] = vertices.get(id) ?? []
    // A link is no value to write.
    if (vertex === undefined || node === undefined || Option.isNone(value) || ApiGraph.isLink(value.value)) {
      continue
    }
    const slot = Option.flatMap(readOn(node, reading), ({ layout }) =>
      Array.findFirst(layout.inputs, ({ name }) => name === input)
    )
    for (const { isSentAsIs, node: holder, widget } of holdersOf(conversion, vertex, node, input, slot)) {
      const holds =
        isSentAsIs || Option.isNone(slot)
          ? Result.succeed(unwrapList(value.value))
          : holdingFor(node.type, slot.value, value.value)
      if (Result.isSuccess(holds)) {
        toWrite.set(holder, { ...toWrite.get(holder), [widget]: holds.success })
      } else {
        const problem = Problem.cases.QueueTimeValue.make({ nodeId: id, input, reason: holds.failure })
        refused.set(`${id}.${input}`, problem)
      }
    }
  }
  // The file as it is, unless the editor gives some of its nodes other ids when it
  // opens it, which `workflow` then has.
  const opened = settled(editor)
  const base = Equal.equals(idsIn(opened), idsIn(editor)) ? editor : opened
  const written = (nodes: ReadonlyArray<Node>): ReadonlyArray<Node> =>
    Array.map(nodes, (node) => {
      const values = toWrite.get(`${node.id}`)
      return values === undefined ? node : holdingValues(node, values, reading, places.get(`${node.id}`))
    })
  const after: EditorWorkflow = {
    ...base,
    nodes: written(base.nodes),
    ...(base.definitions === undefined
      ? {}
      : {
          definitions: {
            ...base.definitions,
            subgraphs: Array.map(base.definitions.subgraphs ?? [], (subgraph) => ({
              ...subgraph,
              nodes: written(subgraph.nodes)
            }))
          }
        })
  }
  const { api: sent } = yield* convert(after, reading)
  const problems = [
    ...otherNodes(workflow, sent),
    ...Array.map(
      differing(workflow, sent),
      ([nodeId, input]) =>
        refused.get(`${nodeId}.${input}`) ??
        Problem.cases.Unplaceable.make({
          nodeId,
          input,
          reason: "the saved workflow has no widget that holds the value of this input alone"
        })
    )
  ]
  return Array.isReadonlyArrayNonEmpty(problems) ? yield* new ConversionFailed({ problems }) : after
})

// -----------------------------------------------------------------------------
// Converting from the API format
// -----------------------------------------------------------------------------

/**
 * Options for `fromApi`.
 *
 * @since 0.0.4
 * @category conversion
 */
export interface FromApiOptions {
  /**
   * The mode every "control after generate" choice is saved in, such as the
   * one after a seed. `fixed` unless given, so that the workflow, opened in
   * the editor, runs with the values it holds, as the API workflow does.
   */
  readonly controlMode?: NodeSpec.ControlMode | undefined
  /**
   * What becomes of an id that is not a whole number, such as `"sampler"` or a
   * subgraph's `"12:5"`. `number`, unless given: the node gets the next free
   * number. `keep`: it keeps the id, as when the editor opens a workflow in the
   * API format itself, which writes `12:5` as `12_5`.
   */
  readonly nodeIds?: "number" | "keep" | undefined
  /**
   * What becomes of an input that the editor cannot hold as it is given.
   * `refuse`, unless given: the conversion fails, and says what to change.
   * `drop`: the node goes without it, as when the editor opens a workflow in the
   * API format itself, and a text that the editor rewrites when it queues stays
   * as it is. `toApi` then gives another workflow back, which does not matter
   * to a picture of this one.
   */
  readonly unplaceable?: "refuse" | "drop" | undefined
}

// The layout, in the editor's canvas units: a column for each depth, `COLUMN`
// apart, each node `NODE_WIDTH` wide and `GAP` below the one above it, which
// leaves room for the 30 of the title bar the editor draws above a node's
// position. A node is as tall as `LGraphNode.computeSize` makes it: `SLOT` for
// each row of sockets, `WIDGET` for each value its widgets save, but `TEXT`
// for a text box, and 6 more, or 14 with widgets.
const COLUMN = 400
const NODE_WIDTH = 320
const GAP = 60
const SLOT = 20
const WIDGET = 24
const TEXT = 96

// The ids that are not numbers as the editor keeps them when it opens a workflow
// in the API format (`loadApiJson`): a `:` parts the ids of nested nodes there,
// so it becomes a `_`, with more after it when another node has that id.
const keptNames = (
  ids: ReadonlyArray<string>,
  names: ReadonlyArray<string>
): ReadonlyArray<readonly [string, string]> =>
  Array.mapAccum(names, HashSet.fromIterable(ids), (taken, id) => {
    if (!String.includes(id, ":")) {
      return [taken, [id, id] as const] as const
    }
    let name = String.replaceAll(id, ":", "_")
    while (HashSet.has(taken, name)) {
      name = `${name}_`
    }
    return [HashSet.add(taken, name), [id, name] as const] as const
  })[1]

// The editor's id for each node: its API id when that is a whole number the
// editor counts, else the next free one after the largest of those, in the
// workflow's order, as the editor gives a node a new id (`freeAfter`), or the
// name it keeps.
const editorIds = (ids: ReadonlyArray<string>, nodeIds: "number" | "keep"): ReadonlyMap<string, NodeId> => {
  const kept = Array.getSomes(
    Array.map(ids, (id) => Option.map(decodeCountedId(id), (number) => [id, number] as const))
  )
  const keeps = new Set(Array.map(kept, ([id]) => id))
  const others = Array.filter(ids, (id) => !keeps.has(id))
  if (nodeIds === "keep") {
    return new Map<string, NodeId>([...kept, ...keptNames(ids, others)])
  }
  const [, minted] = Array.mapAccum(
    others,
    {
      ids: HashSet.fromIterable(keeps),
      last: Array.reduce(kept, 0, (last, [, number]) => Math.max(last, number))
    },
    (taken: Taken, id) => {
      const number = freeAfter(taken)
      return [{ ids: HashSet.add(taken.ids, `${number}`), last: number }, [id, number] as const] as const
    }
  )
  return new Map([...kept, ...minted])
}

// How many rows each DynamicGroup holds, by name, read from the inputs a
// prompt gives its rows (`loras.1.strength` is in the second row of `loras`),
// since the editor never sends the count. A group inside an option or a row
// is named by its path (`format.loras`, `loras.0.inner`).
const rowCounts = (inputs: ReadonlyArray<string>): Readonly<Record<string, number>> => {
  const counts = new Map<string, number>()
  for (const input of inputs) {
    const parts = String.split(input, ".")
    for (let at = 1; at < parts.length - 1; at++) {
      const row = Option.flatMap(Array.get(parts, at), (part) => decodeCountedId(part))
      if (Option.isSome(row)) {
        const group = Array.join(Array.take(parts, at), ".")
        counts.set(group, Math.max(counts.get(group) ?? 0, row.value + 1))
      }
    }
  }
  return Record.fromEntries(counts)
}

// One socket of a node, as the editor saves it: the label it shows in place
// of the name, `widget` when it belongs to a widget, and the output that
// feeds it, by API id.
interface Socket {
  readonly name: string
  readonly label: Option.Option<string>
  readonly type: string
  readonly widget: boolean
  readonly from: Option.Option<readonly [node: string, slot: number]>
}

// A node of the API workflow as the editor holds it, before it is placed and
// its links are numbered.
interface Draft {
  readonly id: string
  readonly node: ApiNode
  readonly spec: NodeSpec.NodeSpec
  readonly sockets: ReadonlyArray<Socket>
  readonly values: ReadonlyArray<unknown>
  readonly height: number
}

const isText = ({ slot }: Placed): boolean =>
  Option.exists(slot, ({ spec }) => NodeSpec.InputSpec.guards.String(spec) && spec.multiline)

// One node as the editor holds it, with the widgets its class draws for the
// values it is given, and every input it cannot hold as it is given. The draft
// is without those, but has a text that the editor rewrites.
const draftNode = (
  id: string,
  node: ApiNode,
  spec: NodeSpec.NodeSpec,
  control: NodeSpec.ControlMode
): readonly [draft: Draft, problems: ReadonlyArray<Problem>] => {
  const inputs = Array.map(Record.toEntries(node.inputs), ([name, value]) => [name, unwrapCurve(value)] as const)
  const links = new Map(
    Array.filterMap(inputs, ([name, value]) =>
      ApiGraph.isLink(value) ? Result.succeed([name, value] as const) : Result.failVoid
    )
  )
  // A list that is no link is a `MalformedLink`, which `editorOf` reports.
  const values = new Map(Array.filter(inputs, ([, value]) => !Array.isArray(value)))
  const saved = Saved.ByName({
    values: {
      ...rowCounts(Array.map(inputs, ([name]) => name)),
      ...Record.fromEntries(
        Array.map(Array.fromIterable(values), ([name, value]) => [name, unwrapList(value)] as const)
      )
    }
  })
  const drawn = drawnIn(spec)
  const layout = widgetLayout(spec, saved)
  const problems: Array<Problem> = []
  const misplaced = new Set<string>()
  const unplaceable = (input: string, reason: string) => {
    misplaced.add(input)
    problems.push(Problem.cases.Unplaceable.make({ nodeId: id, input, reason }))
  }

  const socket = (name: string, type: string, widget: boolean, label = Option.none<string>()): Socket => ({
    name,
    label,
    type,
    widget,
    from: Option.fromUndefinedOr(links.get(name))
  })
  // Inputs that take only a link: those without a widget, an Autogrow's
  // copies, and the inputs a `Dynamic` input expands into, under its name.
  const linkOnly = (name: string): boolean =>
    Array.some(layout.inputs, (slot) =>
      NodeSpec.InputSpec.guards.Autogrow(slot.spec)
        ? Array.some(NodeSpec.expandedInputs(slot, undefined), (copy) => copy.name === name)
        : NodeSpec.InputSpec.guards.Dynamic(slot.spec)
          ? String.startsWith(name, `${slot.name}.`)
          : slot.name === name && Option.isNone(drawn(slot))
    )
  // The sockets of one input: an Autogrow's, one for each copy up to the last
  // linked, or as many as its `min`, and an empty one after them, as the editor
  // shows them; a `Dynamic` input's, one for each of its inputs that is linked;
  // a widget's, unless it has none; or the input's own.
  const socketsOf = (slot: NodeSpec.InputSlot): ReadonlyArray<Socket> => {
    if (NodeSpec.InputSpec.guards.Autogrow(slot.spec)) {
      const copies = NodeSpec.expandedInputs(slot, undefined)
      const last = Array.reduce(copies, -1, (found, copy, index) => (links.has(copy.name) ? index : found))
      // Each copy shows the name it has in the Autogrow (`a`, `image0`).
      return Array.map(Array.take(copies, Math.max(last + 1, slot.spec.min) + 1), (copy) =>
        socket(copy.name, NodeSpec.typeOf(copy.spec), false, Option.some(String.slice(copy.name, slot.name.length + 1)))
      )
    }
    if (NodeSpec.InputSpec.guards.Dynamic(slot.spec)) {
      return Array.filterMap(Array.fromIterable(links.keys()), (name) =>
        String.startsWith(name, `${slot.name}.`) ? Result.succeed(socket(name, "*", false)) : Result.failVoid
      )
    }
    const widget = drawn(slot)
    return hasNoSocket(widget) ? [] : [socket(slot.name, NodeSpec.socketType(slot), Option.isSome(widget))]
  }
  const sockets = Array.flatMap(layout.inputs, (slot) => socketsOf(slot))
  const socketNames = new Set(Array.map(sockets, ({ name }) => name))

  // What a widget starts at when the workflow gives it nothing to hold: its
  // default, or for a DynamicGroup, how many rows it holds, `min` at least, as
  // the editor holds no fewer. A save by name reads no position.
  const startsAt = (slot: Option.Option<NodeSpec.InputSlot>): unknown =>
    Option.getOrNull(
      Option.flatMap(slot, (each) =>
        Option.map(valueAt(saved, 0, each), (start) =>
          NodeSpec.InputSpec.guards.DynamicGroup(each.spec) && Predicate.isNumber(start)
            ? Math.max(each.spec.min, start)
            : start
        )
      )
    )
  const valued = Array.getSomes(widgetsOf(layout, saved))
  const entries = Array.flatMap(layout.widgets, (widget) => {
    const { name, slot } = widget
    const linked = links.has(name)
    const value = values.has(name) ? Option.some(values.get(name)) : Option.none()
    if (linked && !socketNames.has(name)) {
      unplaceable(name, "its widget has no socket in the editor, so no link can reach it")
    }
    if (linked && Option.exists(slot, (input) => NodeSpec.InputSpec.guards.DynamicCombo(input.spec))) {
      unplaceable(name, "ComfyUI matches a link to none of its options, and the editor holds one of them")
    }
    const heldFor = (input: NodeSpec.InputSlot, given: unknown): unknown =>
      Result.getOrElse(holdingFor(spec.classType, input, given), (reason) => {
        problems.push(Problem.cases.QueueTimeValue.make({ nodeId: id, input: name, reason }))
        return unwrapList(given)
      })
    const holds = Sends.$match(widget.drawn.sends, {
      Held: () =>
        Option.match(slot, {
          onNone: () => null,
          onSome: (input) => {
            if (Option.isSome(value)) {
              return heldFor(input, value.value)
            }
            // Left out, it holds its default, written so that the editor sends
            // that: it rewrites some text when it queues.
            const start = startsAt(slot)
            const kept =
              linked ||
              !Predicate.isString(start) ||
              Option.contains(Result.getSuccess(queued(spec.classType, input, start)), start)
            return kept ? start : heldFor(input, start)
          }
        }),
      Fixed: ({ value: sent }) => {
        if (Option.exists(value, (given) => !Equal.equals(wrapList(sent), given))) {
          unplaceable(name, "the editor sends a value of its own for this widget")
        }
        return startsAt(slot)
      },
      Computed: ({ value: compute }) => {
        const computed = compute(node.inputs, valued)
        if (Option.exists(value, (given) => !Equal.equals(wrapList(computed), given))) {
          unplaceable(
            name,
            "the editor works this out from the node's other widgets when it queues, and sends another value"
          )
        }
        return computed
      },
      Nothing: () => {
        if (Option.isSome(value)) {
          unplaceable(name, "the editor saves this widget's value but never sends it")
        }
        return startsAt(slot)
      },
      QueueTime: ({ reason }) => {
        if (!linked) {
          problems.push(Problem.cases.QueueTimeValue.make({ nodeId: id, input: name, reason }))
        }
        return startsAt(slot)
      }
    })
    return Array.map(widget.drawn.saves, (fill) => filled(fill, holds, control) ?? null)
  })

  const widgetNames = new Set(Array.map(layout.widgets, ({ name }) => name))
  for (const [name, value] of inputs) {
    const link = links.has(name)
    if (widgetNames.has(name) || (link && socketNames.has(name)) || (Array.isArray(value) && !link)) {
      continue
    }
    // The editor sends a value for such a socket only from a subgraph's
    // widget, which `fromApi` does not make.
    if (!link && (socketNames.has(name) || linkOnly(name))) {
      unplaceable(
        name,
        "it is a socket in the editor, which takes a link, not a value; link it to a node that outputs the value, such as PrimitiveInt"
      )
    } else {
      problems.push(Problem.cases.UnknownInput.make({ nodeId: id, classType: spec.classType, input: name }))
    }
  }

  const widgetHeight = Array.reduce(
    layout.widgets,
    0,
    (height, widget) => height + (isText(widget) ? TEXT : WIDGET * widget.drawn.saves.length)
  )
  const rows = Math.max(
    1,
    Array.countBy(sockets, ({ widget }) => !widget),
    spec.outputs.length
  )
  const draft: Draft = {
    id,
    node,
    spec,
    sockets: Array.map(sockets, (each) => (misplaced.has(each.name) ? { ...each, from: Option.none() } : each)),
    values: entries,
    height: SLOT * rows + (widgetHeight > 0 ? widgetHeight + 8 : 0) + 6
  }
  return [draft, problems]
}

// What ComfyUI refuses in a workflow's links: lists that are no link, links
// to a node or an output that is not there, and loops.
const linkProblems = (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  links: ApiGraph.ApiGraph
): ReadonlyArray<Problem> => [
  ...Array.map(links.malformed, (malformed) => Problem.cases.MalformedLink.make(malformed)),
  ...Array.map(links.missing, (missing) => Problem.cases.MissingSource.make(missing)),
  ...Array.map(ApiGraph.missingOutputs(workflow, specs, links.links), (missing) =>
    Problem.cases.MissingOutput.make(missing)
  ),
  ...Array.map(ApiGraph.loops(links.graph), (nodes) => Problem.cases.Loop.make({ nodes }))
]

// How far each node is from a node that reads no other: the longest path of
// links to it, by API id. The links form no loop.
const depths = (graph: Graph.DirectedGraph<string, ApiGraph.Wire>): ReadonlyMap<string, number> => {
  const byIndex = new Map<Graph.NodeIndex, number>()
  const byId = new Map<string, number>()
  for (const [index, id] of Graph.entries(Graph.topo(graph))) {
    const depth = Array.reduce(Graph.neighborsDirected(graph, index, "incoming"), 0, (deepest, before) =>
      Math.max(deepest, (byIndex.get(before) ?? 0) + 1)
    )
    byIndex.set(index, depth)
    byId.set(id, depth)
  }
  return byId
}

const packKeys = ["cnr_id", "aux_id", "ver"] as const

// The node pack a node comes from, which the editor sends in `_meta` from
// the node's properties (`graphToPrompt`).
const packOf = ({ _meta: meta }: ApiNode): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(packKeys, (key) =>
        Option.map(
          Option.filter(Record.get(meta ?? {}, key), (value) => Predicate.isString(value)),
          (value) => [key, value] as const
        )
      )
    )
  )

// The workflow in the editor's format: each node placed by depth, its links
// numbered in the order of the nodes and their sockets. A link from an output
// that is not there is left out.
const assemble = (
  drafts: ReadonlyArray<Draft>,
  graph: Graph.DirectedGraph<string, ApiGraph.Wire>,
  nodeIds: "number" | "keep"
): EditorWorkflow => {
  const ids = editorIds(
    Array.map(drafts, ({ id }) => id),
    nodeIds
  )
  const editorId = (id: string): NodeId => ids.get(id) ?? 0
  const specOf = new Map(Array.map(drafts, ({ id, spec }) => [id, spec] as const))
  const depth = depths(graph)
  const tops = new Map<number, number>()
  const placed = Array.map(drafts, (draft) => {
    const column = depth.get(draft.id) ?? 0
    const y = tops.get(column) ?? 0
    tops.set(column, y + draft.height + GAP)
    return { draft, column, y }
  })
  const order = new Map(
    Array.map(
      Array.sort(
        Array.map(placed, ({ column }, index) => [column, index] as const),
        Order.Tuple([Order.Number, Order.Number])
      ),
      ([, index], at) => [index, at] as const
    )
  )
  const links: Array<Link> = []
  const outputLinks = new Map<string, Array<number>>()
  const inputs = Array.map(drafts, ({ id, sockets }) =>
    Array.map(sockets, ({ from, label, name, type, widget }, slot): InputSlot => {
      const reached = Option.flatMap(from, ([source, output]) =>
        Option.map(
          Option.flatMap(Option.fromUndefinedOr(specOf.get(source)), (spec) => Array.get(spec.outputs, output)),
          (each) => [source, output, each.type] as const
        )
      )
      const link = Option.map(reached, ([source, output, linkType]) => {
        const linkId = links.length + 1
        links.push([linkId, editorId(source), output, editorId(id), slot, linkType])
        const key = `${source}:${output}`
        outputLinks.set(key, [...(outputLinks.get(key) ?? []), linkId])
        return linkId
      })
      return {
        name,
        ...Option.match(label, { onNone: () => ({}), onSome: (shown) => ({ label: shown }) }),
        type,
        ...(widget ? { widget: { name } } : {}),
        link: Option.getOrNull(link)
      }
    })
  )
  const nodes = Array.map(placed, ({ column, draft, y }, index): Node => {
    const { id, node, spec } = draft
    const { _meta: meta } = node
    const title = meta?.title
    return {
      id: editorId(id),
      type: spec.classType,
      pos: [column * COLUMN, y],
      size: [NODE_WIDTH, draft.height],
      flags: {},
      order: order.get(index) ?? index,
      mode: 0,
      inputs: Option.getOrElse(Array.get(inputs, index), () => []),
      outputs: Array.map(spec.outputs, (output, slot) => {
        const linked = outputLinks.get(`${id}:${slot}`) ?? []
        return { name: output.name, type: output.type, links: Array.isReadonlyArrayNonEmpty(linked) ? linked : null }
      }),
      ...(title === undefined || title === spec.displayName ? {} : { title }),
      properties: { "Node name for S&R": spec.classType, ...packOf(node) },
      widgets_values: draft.values
    }
  })
  return {
    last_node_id: Array.reduce(Array.fromIterable(ids.values()), 0, (last, each) =>
      Predicate.isNumber(each) ? Math.max(last, each) : last
    ),
    last_link_id: links.length,
    nodes,
    links,
    groups: [],
    config: {},
    extra: {},
    version: 0.4
  }
}

const editorOf = (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  virtual: Readonly<Record<string, VirtualNode>>,
  { controlMode: control = "fixed", nodeIds = "number", unplaceable = "refuse" }: FromApiOptions
): Result.Result<EditorWorkflow, Array.NonEmptyReadonlyArray<Problem>> => {
  const links = ApiGraph.fromNodes(workflow)
  const nodes = Array.map(
    Record.toEntries(workflow),
    ([id, node]): readonly [draft: Option.Option<Draft>, problems: ReadonlyArray<Problem>] => {
      const { class_type: classType } = node
      return Record.has(virtual, classType)
        ? [Option.none(), [Problem.cases.EditorOnlyClass.make({ nodeId: id, classType })]]
        : Option.match(Record.get(specs, classType), {
            onNone: () => [Option.none(), [Problem.cases.UnknownNodeClass.make({ nodeId: id, classType })]],
            onSome: (spec) => {
              const [draft, problems] = draftNode(id, node, spec, control)
              return [Option.some(draft), problems]
            }
          })
    }
  )
  const problems = [...Array.flatMap(nodes, ([, each]) => each), ...linkProblems(workflow, specs, links)]
  return Result.map(
    orProblems(
      Array.getSomes(Array.map(nodes, ([draft]) => draft)),
      // Those of one input keep only that from its node.
      Array.filter(problems, (problem) => unplaceable === "refuse" || !Predicate.hasProperty(problem, "input"))
    ),
    (drafts) => assemble(drafts, links.graph, nodeIds)
  )
}

/**
 * Converts a workflow in the API format, such as one `Graph` makes or
 * a prompt ComfyUI ran, to the editor's format, with the `NodeSpec`s of its
 * classes, so that it can be opened and changed in ComfyUI's editor or saved
 * with `SaveWorkflow`. `toApi` gives the workflow back, but for the changes
 * below.
 *
 * - **Node ids.** The editor's are numbers. A node keeps an id that is a whole
 *   number (`"12"`); any other (`"sampler"`, a subgraph's `"12:5"`) gets the
 *   next free number after the largest kept, in the workflow's order, and
 *   `toApi` gives the node back under it. `nodeIds` can have them kept.
 * - **Widgets.** `widgets_values` holds an entry for each widget, in the order
 *   the editor builds them: each "control after generate" choice saved as
 *   `controlMode` (`fixed` unless given), so the editor runs the seed it
 *   holds; a list unwrapped from `{ "__value__": [...] }`, and a curve from
 *   `{ "__type__": "CURVE", "__value__": {...} }`; a dynamic prompt
 *   escaped so that the editor sends it as it is (`{`, `}`, `|` and `/`
 *   written so that it reads no choice and no comment); and the entries the
 *   prompt never sees, such as an upload button's, a DynamicGroup's row count
 *   (from the rows the prompt gives) and the values the editor works out
 *   itself (CustomCombo's index). A widget the workflow leaves out starts at
 *   its default, which `toApi` then sends, as the editor sends every widget.
 *   So does an input the editor gives the class itself (a 3D view's `image`).
 * - **Links.** A linked input is a socket, a widget's with a `widget` entry,
 *   with the link in `links` and in its source's output. An Autogrow's copies
 *   are sockets named under it (`images.image0`).
 * - **Titles and packs.** `_meta.title` is the node's title, unless it is the
 *   class's display name; `_meta`'s `cnr_id`, `aux_id` and `ver` go to the
 *   node's properties, where the editor reads them. Other keys of a node or
 *   its `_meta` are not kept.
 * - **Layout.** Nodes are laid out left to right in columns by depth (the
 *   longest chain of links from a node that reads none), top to bottom in
 *   the workflow's order within a column, sized as the editor sizes them.
 *   With no saved view (`extra.ds`), the editor fits the view to them.
 *
 * It refuses what the editor cannot hold as given, listing every case in one
 * `ConversionFailed`: classes the specs lack or that the editor takes for its
 * own (`VirtualNodes`), broken links and loops, inputs the node does not have,
 * values for inputs that are only sockets, links to widgets without a
 * socket, values other than the editor's own for its widgets, and values the
 * editor makes when it queues, which `toApi` refuses too. `unplaceable` can
 * have it drop such an input instead, but for a class it has no spec of and a
 * loop.
 *
 * **Example** (Opening an API-format workflow in the editor)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const editor = Effect.runSync(EditorWorkflow.fromApi(Samples.txt2img, specs))
 * const sampler = editor.nodes.find((node) => node.type === "KSampler")
 *
 * sampler?.widgets_values // => [156680208700286, "fixed", 20, 8, "euler", "normal", 1]
 * Effect.runSync(EditorWorkflow.toApi(editor, specs))["3"] // => Samples.txt2img["3"]
 * ```
 *
 * **Example** (Numbering a node whose id is not a number)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const workflow = {
 *   photo: { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
 *   "2": { class_type: "SaveImage", inputs: { images: ["photo", 0], filename_prefix: "cat" }, _meta: { title: "Save Image" } }
 * }
 * const editor = Effect.runSync(EditorWorkflow.fromApi(workflow, specs))
 *
 * editor.nodes.map((node) => node.id) // => [2, 3]
 * Effect.runSync(EditorWorkflow.toApi(editor, specs))["2"]?.inputs // => { images: ["3", 0], filename_prefix: "cat" }
 * ```
 *
 * @since 0.0.4
 * @category conversion
 */
export const fromApi = Effect.fnUntraced(function* (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  options?: FromApiOptions
): Effect.fn.Return<EditorWorkflow, ConversionFailed> {
  const virtual = yield* VirtualNodes
  const converted = editorOf(workflow, specs, virtual, options ?? {})
  return yield* Effect.mapError(Effect.fromResult(converted), (problems) => new ConversionFailed({ problems }))
})

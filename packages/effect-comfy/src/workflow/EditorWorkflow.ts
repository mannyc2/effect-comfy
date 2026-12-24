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
 *   node's class, only `null`s are. A node that also saved
 *   `widgets_values_named` is read by name instead, and a widget it does not
 *   name starts at its default (`NamedValuesRestore` turns this off, for the
 *   editor of ComfyUI 0.46), as is one that saved an object keyed by name in
 *   place of the list.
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
  Equal,
  Graph,
  HashSet,
  Option,
  Order,
  pipe,
  Predicate,
  Record,
  Result,
  Schema,
  String
} from "effect"
import type { ApiNode } from "./ApiWorkflow.ts"
import * as ApiGraph from "../internal/apiGraph.ts"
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
 * One reason a workflow cannot be converted. `node` is the id the node has in
 * the API format (`"12:5"` inside a subgraph).
 *
 * From the editor's format (`toApi`):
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
 *   class does not have; `outputs` is how many it has.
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
  UnknownNodeClass: { node: Schema.String, classType: Schema.String },
  WidgetsMismatch: { node: Schema.String, classType: Schema.String, expected: Schema.Int, actual: Schema.Int },
  QueueTimeValue: { node: Schema.String, input: Schema.String, reason: Schema.String },
  Unresolved: { node: Schema.String, input: Schema.String, reason: Schema.String },
  EditorOnlyClass: { node: Schema.String, classType: Schema.String },
  MalformedLink: { node: Schema.String, input: Schema.String },
  MissingSource: { node: Schema.String, input: Schema.String, source: Schema.String },
  MissingOutput: {
    node: Schema.String,
    input: Schema.String,
    source: Schema.String,
    classType: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) },
  UnknownInput: { node: Schema.String, classType: Schema.String, input: Schema.String },
  Unplaceable: { node: Schema.String, input: Schema.String, reason: Schema.String }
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
    `Node ${node}'s ${input}: ${reason}. Reconnect it in ComfyUI and save the workflow again.`,
  EditorOnlyClass: ({ classType, node }) =>
    `Node ${node} is a ${classType}, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it.`,
  MalformedLink: ({ input, node }) => Format.malformedLink(node, input),
  MissingSource: ({ input, node, source }) => Format.missingSource(node, input, source),
  MissingOutput: (link) => Format.missingOutput(link),
  Loop: ({ nodes }) => Format.loop(nodes),
  UnknownInput: ({ classType, input, node }) =>
    `Node ${node} sets "${input}", which ${classType} does not have in the editor, so the editor would not send it. Remove it, or update the node to the version that has it.`,
  Unplaceable: ({ input, node, reason }) => `Node ${node}'s ${input}: ${reason}.`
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

/**
 * One graph of a workflow, its own or a subgraph's, as the editor loads it:
 * each node has the id it has there, which is a new one when its own was
 * taken. The links name nodes by those ids, and an input names a link only
 * when the link ends at its node.
 */
interface Loaded {
  readonly nodes: ReadonlyArray<Node>
  readonly links: ReadonlyMap<number, SavedLink>
}

interface Definition extends Loaded {
  readonly subgraph: Subgraph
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

const withEnds = (link: Link, idOf: (saved: NodeId) => NodeId): Link =>
  isTupleLink(link)
    ? [link[0], idOf(link[1]), link[2], idOf(link[3]), link[4], ...Array.drop(link, 5)]
    : { ...link, origin_id: idOf(link.origin_id), target_id: idOf(link.target_id) }

// Loads one graph after those that have the ids `taken`. A node that gets a new
// id keeps its links, unless it shared its own with another node: a link that
// names a shared id is one of the node that has it in the end.
const loadGraph = (
  taken: Taken,
  saved: { readonly nodes: ReadonlyArray<Node>; readonly links?: ReadonlyArray<Link> | undefined }
): readonly [Taken, Loaded] => {
  const [after, nodes] = Array.mapAccum(saved.nodes, taken, (before, node) => take(before, node))
  const ids = new Map<string, Option.Option<NodeId>>()
  for (const [{ id: was }, { id }] of Array.zip(saved.nodes, nodes)) {
    ids.set(`${was}`, ids.has(`${was}`) ? Option.none() : Option.some(id))
  }
  const idOf = (was: NodeId): NodeId =>
    Option.getOrElse(Option.flatten(Option.fromUndefinedOr(ids.get(`${was}`))), () => was)
  const links = linksById(Array.map(saved.links ?? [], (link) => withEnds(link, (was) => idOf(was))))
  const linked = (node: Node, { link }: InputSlot): boolean =>
    Predicate.isNotNullish(link) && links.get(link)?.target === `${node.id}`
  return [
    after,
    {
      nodes: Array.map(nodes, (node) =>
        node.inputs === undefined
          ? node
          : {
              ...node,
              inputs: Array.map(node.inputs, (input) => (linked(node, input) ? input : { ...input, link: null }))
            }
      ),
      links
    }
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

const idsOf = (nodes: ReadonlyArray<Node>): HashSet.HashSet<string> =>
  HashSet.fromIterable(Array.map(nodes, ({ id }) => `${id}`))

// The root graph and the subgraph definitions, by id, as the editor loads them.
interface Opened {
  readonly root: Loaded
  readonly definitions: Readonly<Record<string, Definition>>
}

/**
 * Reads a workflow as the editor does (`LGraph.configure`), which makes node
 * ids unique across the root graph and all definitions: first the definitions'
 * (`normalizeSubgraphDefinitions`), which leave the root graph's ids alone,
 * then the root graph's, each in the file's order. Of definitions that share
 * an id, and of a definition's nodes that do, the first wins.
 */
const load = (editor: EditorWorkflow): Opened => {
  const [{ last }, definitions] = Array.mapAccum(
    firstOfEach(subgraphsOf(editor.definitions), (subgraph) => subgraph.id),
    { ids: idsOf(editor.nodes), last: lastNodeId(editor) },
    (taken, subgraph) => {
      const nodes = firstOfEach(subgraph.nodes, ({ id }) => `${id}`)
      const [after, loaded] = loadGraph(taken, { nodes, links: subgraph.links })
      return [after, { subgraph, ...loaded }] as const
    }
  )
  const [, root] = loadGraph({ ids: idsOf(Array.flatMap(definitions, ({ nodes }) => nodes)), last }, editor)
  return { root, definitions: Record.fromIterableBy(definitions, ({ subgraph }) => subgraph.id) }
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
// saves one value per such input, in order (`_applyPromotedWidgetValues`),
// and by the input's name, read first with `restoreNamed`.
// `within` lists the definitions the instance is inside, and its own.
const promotions = (
  definitions: Readonly<Record<string, Definition>>,
  { links, nodes, subgraph }: Definition,
  instance: Node,
  within: ReadonlyArray<string>,
  restoreNamed: boolean
): ReadonlyArray<Option.Option<Promoted>> => {
  const byId = new Map(Array.map(nodes, (node) => [`${node.id}`, node] as const))
  // The first inner widget each subgraph input feeds, in the order of the links.
  const widgets = new Map<number, Promoted>()
  for (const link of links.values()) {
    const node = link.origin === SUBGRAPH_INPUT ? byId.get(link.target) : undefined
    if (node !== undefined && !widgets.has(link.originSlot)) {
      const widget = widgetBehind(definitions, node, link.targetSlot, within, restoreNamed)
      if (Option.isSome(widget)) {
        widgets.set(link.originSlot, widget.value)
      }
    }
  }
  const values = isList(instance.widgets_values) ? instance.widgets_values : []
  const named = restoreNamed ? instance.widgets_values_named : undefined
  const [, promoted] = Array.mapAccum(subgraph.inputs ?? [], 0, (index, input, slot) => {
    const widget = widgets.get(slot)
    return widget === undefined
      ? ([index, Option.none<Promoted>()] as const)
      : ([
          index + 1,
          Option.some({
            saved: Option.orElse(
              named === undefined ? Array.get(values, index) : Record.get(named, input.name),
              () => widget.saved
            ),
            from: widget.from
          })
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
  within: ReadonlyArray<string>,
  restoreNamed: boolean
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
  const shown = promotions(definitions, nested, node, [...within, nested.subgraph.id], restoreNamed)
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
  within: ReadonlyArray<string>,
  restoreNamed: boolean
): ReadonlyArray<Option.Option<Promoted>> =>
  Array.map(promotions(definitions, definition, instance, within, restoreNamed), (widget, slot) =>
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
  definitions: Readonly<Record<string, Definition>>,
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
  if (boundary !== undefined) {
    sources.set(SUBGRAPH_INPUT, boundary.inputs)
  }
  for (const node of nodes) {
    const id = `${node.id}`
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
            promoted: promotedWidgets(definitions, definition, node, inputs, inside, restoreNamed)
          })
        ),
        outputs: Graph.addNode(graph, Vertex.SubgraphOutputs())
      }
      problems.push(
        ...addScope(
          graph,
          definitions,
          { nodes: definition.nodes, links: definition.links, path: at, boundary: inner, within: inside },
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
  // A node's input follows the link it names. A link that no input names, as
  // editors leave behind, is not followed, though ComfyUI 0.48's connects it.
  for (const node of nodes) {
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
  // `NamedValuesRestore`.
  readonly restoreNamed: boolean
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
      Option.flatMap(
        Result.getSuccess(widgetValues(from.node, `${from.node.id}`, spec, conversion.restoreNamed)),
        (widgets) => valueOf(widgets, from.widget)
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
      Resolution.match(handler(conversion.restoreNamed ? restoredByName(node) : node, slot, siblings.nodes), {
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

// One entry a widget saves, as `fromApi` writes it: the value the widget
// holds, a value of its own, the mode a "control after generate" choice is
// saved in, or one of a bounding box's fields, which the editor saves after
// the box: the box's own, or else its default's
// (`{ x: 0, y: 0, width: 512, height: 512 }`).
type Fill = Data.TaggedEnum<{
  Holding: {}
  Always: { readonly value: unknown }
  Control: {}
  BoxField: { readonly field: "x" | "y" | "width" | "height"; readonly otherwise: number }
}>

const Fill = Data.taggedEnum<Fill>()

const holding = Fill.Holding()
const always = (value: unknown): Fill => Fill.Always({ value })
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
// `socketless` when the editor gives the input no socket although its spec
// does not say so.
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
// 1.59.6), by type. The value types' widgets are `valueWidget`'s.
const editorWidgets: Readonly<Record<string, Drawn>> = {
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
  COMFY_BRANCH_INPUT_NAMES: held(),
  // The box, then its x, y, width and height fields, saved but not sent.
  BOUNDING_BOX: held(boxField("x", 0), boxField("y", 0), boxField("width", 512), boxField("height", 512)),
  // Filled in only when the node runs.
  IMAGECOMPARE: fixed(["", ""]),
  RESOLUTION_PREVIEW: unsent(),
  CAMERA_INFO_STATE: unsent(),
  AUDIO_UI: unsent(),
  CAMERA_ANGLE_VIEW: unsent(holding),
  // How many rows a DynamicGroup holds, followed by the rows' fields
  // (`NodeSpec.optionInputs`), in a hidden widget (`dynamicGroupWidget.ts`).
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
      always("upload3dmodel"),
      always("uploadExtraResources"),
      always("clear"),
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
    Int: ({ control }) => (control ? held(controlMode) : held()),
    Float: ({ control }) => (control ? held(controlMode) : held()),
    Combo: ({ control }) => (control ? held(controlMode, always("")) : held()),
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
    return type !== own || slot.socketless === true ? Option.some(held()) : Option.none()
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
        Array.take(
          Array.filterMap(spec.inputs, (slot) => Result.fromOption(uploadButton(slot), () => undefined)),
          1
        ),
        (button) => ["upload", button] as const
      ))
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

// A widget the editor draws, in the order it saves their values: an input's
// (`slot`), or, with a `name` alone, one that its extensions add after the
// class's inputs, such as an upload button, or that stays of an option.
interface Placed {
  readonly name: string
  readonly slot: Option.Option<NodeSpec.InputSlot>
  readonly drawn: Drawn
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

// What stays of the option a DynamicCombo starts with. The editor makes a node
// with that option, and when it reads the value it swaps the widgets named
// under the input (`format.codec`). It leaves those beside them, which have
// names of their own: a "control after generate" choice, a choice list's
// filter, a bounding box's fields. The prompt never sees them, but each takes
// a saved value, before the next input's (ComfyUI_frontend 1.61.13).
const leftBehind = (
  drawn: (slot: NodeSpec.InputSlot) => Option.Option<Drawn>,
  slot: NodeSpec.InputSlot
): ReadonlyArray<Placed> =>
  NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)
    ? Array.flatMap(NodeSpec.optionInputs(slot, Option.getOrUndefined(widgetDefault(slot))), (input) => {
        const beside = Option.match(drawn(input), {
          onNone: () => [],
          onSome: ({ saves, sends }) => (Sends.$is("Held")(sends) ? Array.drop(saves, 1) : [])
        })
        return [
          // No input can have such a name: this one holds a value of its own.
          ...Array.map(beside, (fill, index): Placed => ({
            name: `${input.name}.${index}`,
            slot: Option.none(),
            drawn: unsent(fill)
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
  start: number
): Pick<Layout, "inputs" | "widgets"> => {
  const [, placed] = Array.mapAccum(slots, start, (at, slot) => {
    const own = Option.match(drawn(slot), {
      onNone: (): ReadonlyArray<Placed> => [],
      onSome: (each) => [{ name: slot.name, slot: Option.some(slot), drawn: each }]
    })
    const saves = Array.reduce(own, 0, (count, widget) => count + widget.drawn.saves.length)
    const chosen =
      saves > 0
        ? Option.match(valueAt(saved, at, slot), {
            onNone: () => [],
            onSome: (value) => NodeSpec.optionInputs(slot, value)
          })
        : []
    const nested = placeInputs(drawn, chosen, saved, at + saves)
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
    return { name: slot.name, slot: Option.some(slot), drawn: held() }
  })
}

// A node of class `spec` as the editor builds it: its inputs' widgets, then
// those it adds after them.
const widgetLayout = (spec: NodeSpec.NodeSpec, saved: Saved): Layout => {
  const own = placeInputs(drawnIn(spec), spec.inputs, saved, 0)
  const placed = [
    ...own.widgets,
    ...Array.map(addedWidgets(spec), ([name, drawn]): Placed => ({ name, slot: Option.none(), drawn }))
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
// With `restoreNamed`, the values a node saved by name come first; without,
// they are used only when the positions do not fit the class.
const widgetValues = (
  node: Node,
  id: string,
  spec: NodeSpec.NodeSpec,
  restoreNamed: boolean
): Result.Result<ReadonlyArray<Widget>, Problem> => {
  if (restoreNamed && node.widgets_values_named !== undefined) {
    return Result.succeed(byName(spec, node.widgets_values_named))
  }
  return Result.match(positional(node.widgets_values), {
    onFailure: (keyed) => Result.succeed(byName(spec, node.widgets_values_named ?? keyed)),
    onSuccess: (values) => {
      const saved = Saved.ByPosition({ values })
      const layout = widgetLayout(spec, saved)
      const widgets = Option.all(widgetsOf(layout, saved))
      const past = Array.drop(values, layout.entries.length)
      if (Option.isSome(widgets) && (shipsWithComfyUI(spec) || Array.every(past, (value) => value === null))) {
        return Result.succeed(widgets.value)
      }
      return node.widgets_values_named === undefined
        ? Result.fail(
            Problem.cases.WidgetsMismatch.make({
              node: id,
              classType: spec.classType,
              expected: layout.entries.length,
              actual: values.length
            })
          )
        : Result.succeed(byName(spec, node.widgets_values_named))
    }
  })
}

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

// The type of an input's socket: every type it takes, though its widget is of
// one (`FLOAT,INT` shown as `FLOAT`).
const socketType = (slot: NodeSpec.InputSlot): string => slot.socketType ?? specType(slot.spec)

const slotType = (input: InputSlot, slot: NodeSpec.InputSlot): string =>
  Predicate.isString(input.type) ? input.type : socketType(slot)

// One real node, with its inputs resolved.
const convertNode = (
  conversion: Conversion,
  vertex: Graph.NodeIndex,
  { id, node }: Data.TaggedEnum.Value<Vertex, "Node">,
  spec: NodeSpec.NodeSpec
): Result.Result<readonly [string, ApiNode], Array.NonEmptyReadonlyArray<Problem>> => {
  const widgets = widgetValues(node, id, spec, conversion.restoreNamed)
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
  if (usesGroupNodes(editor)) {
    return yield* new ConversionFailed({ problems: [Problem.cases.GroupNodes.make({})] })
  }
  const virtual = yield* VirtualNodes
  const restoreNamed = yield* NamedValuesRestore
  const converted = Result.flatMap(flatten(load(editor), restoreNamed), (graph) =>
    convertGraph({ specs, virtual, restoreNamed, graph, feeds: feedsOf(graph) })
  )
  return yield* Effect.mapError(Effect.fromResult(converted), (problems) => new ConversionFailed({ problems }))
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

// The editor's id for each node: its API id when that is a whole number the
// editor counts, else the next free one after the largest of those, in the
// workflow's order, as the editor gives a node a new id (`freeAfter`).
const editorIds = (ids: ReadonlyArray<string>): ReadonlyMap<string, number> => {
  const kept = Array.filterMap(ids, (id) =>
    Result.fromOption(
      Option.map(decodeCountedId(id), (number) => [id, number] as const),
      () => undefined
    )
  )
  const keeps = new Set(Array.map(kept, ([id]) => id))
  const [, minted] = Array.mapAccum(
    Array.filter(ids, (id) => !keeps.has(id)),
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
// values it is given, or every input it cannot hold.
const draftNode = (
  id: string,
  node: ApiNode,
  spec: NodeSpec.NodeSpec,
  control: NodeSpec.ControlMode
): Result.Result<Draft, Array.NonEmptyReadonlyArray<Problem>> => {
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
  const unplaceable = (input: string, reason: string) => {
    problems.push(Problem.cases.Unplaceable.make({ node: id, input, reason }))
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
        ? Array.some(NodeSpec.optionInputs(slot, undefined), (copy) => copy.name === name)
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
      const copies = NodeSpec.optionInputs(slot, undefined)
      const last = Array.reduce(copies, -1, (found, copy, index) => (links.has(copy.name) ? index : found))
      // Each copy shows the name it has in the Autogrow (`a`, `image0`).
      return Array.map(Array.take(copies, Math.max(last + 1, slot.spec.min) + 1), (copy) =>
        socket(copy.name, specType(copy.spec), false, Option.some(String.slice(copy.name, slot.name.length + 1)))
      )
    }
    if (NodeSpec.InputSpec.guards.Dynamic(slot.spec)) {
      return Array.filterMap(Array.fromIterable(links.keys()), (name) =>
        String.startsWith(name, `${slot.name}.`) ? Result.succeed(socket(name, "*", false)) : Result.failVoid
      )
    }
    return Option.match(drawn(slot), {
      onNone: () => [socket(slot.name, socketType(slot), false)],
      onSome: (widget) =>
        slot.socketless === true || widget.socketless === true ? [] : [socket(slot.name, socketType(slot), true)]
    })
  }
  // The class's inputs, each with those its DynamicCombo option or
  // DynamicGroup rows add, which follow it in the layout.
  const own = new Set(Array.map(spec.inputs, ({ name }) => name))
  const groups = Array.reduce(
    layout.inputs,
    Array.empty<readonly [input: NodeSpec.InputSlot, added: ReadonlyArray<NodeSpec.InputSlot>]>(),
    (found, slot) =>
      Option.match(Array.last(found), {
        onSome: ([input, added]) =>
          own.has(slot.name) ? [...found, [slot, []]] : [...Array.dropRight(found, 1), [input, [...added, slot]]],
        onNone: () => [[slot, []]]
      })
  )
  const widgetless = (slot: NodeSpec.InputSlot): boolean =>
    NodeSpec.InputSpec.guards.Autogrow(slot.spec) ||
    NodeSpec.InputSpec.guards.Dynamic(slot.spec) ||
    Option.isNone(drawn(slot))
  // As the editor adds them when it makes the node
  // (`litegraphService.addInputs`): the sockets of the class's inputs without
  // a widget, in order, then each widget's, followed by those of the inputs
  // its option or rows add, which it inserts there (`dynamicWidgets.ts`).
  const sockets = [
    ...Array.flatMap(groups, ([input]) => (widgetless(input) ? socketsOf(input) : [])),
    ...Array.flatMap(groups, ([input, added]) =>
      widgetless(input) ? [] : [...socketsOf(input), ...Array.flatMap(added, (slot) => socketsOf(slot))]
    )
  ]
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
  const widgets = Array.getSomes(widgetsOf(layout, saved))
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
        problems.push(Problem.cases.QueueTimeValue.make({ node: id, input: name, reason }))
        return startsAt(slot)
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
        const computed = compute(node.inputs, widgets)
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
          problems.push(Problem.cases.QueueTimeValue.make({ node: id, input: name, reason }))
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
      problems.push(Problem.cases.UnknownInput.make({ node: id, classType: spec.classType, input: name }))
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
  return orProblems(
    {
      id,
      node,
      spec,
      sockets,
      values: entries,
      height: SLOT * rows + (widgetHeight > 0 ? widgetHeight + 8 : 0) + 6
    },
    problems
  )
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
  ...Array.filterMap(links.links, (link) =>
    Option.match(
      Option.flatMap(Record.get(workflow, link.source), (source) =>
        Option.map(Record.get(specs, source.class_type), (spec) => [source, spec] as const)
      ),
      {
        onNone: () => Result.failVoid,
        onSome: ([source, spec]) =>
          link.slot < spec.outputs.length
            ? Result.failVoid
            : Result.succeed(
                Problem.cases.MissingOutput.make({
                  ...link,
                  classType: source.class_type,
                  outputs: spec.outputs.length
                })
              )
      }
    )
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
    Array.filterMap(packKeys, (key) =>
      Result.fromOption(
        Option.map(
          Option.filter(Record.get(meta ?? {}, key), (value) => Predicate.isString(value)),
          (value) => [key, value] as const
        ),
        () => undefined
      )
    )
  )

// The workflow in the editor's format: each node placed by depth, its links
// numbered in the order of the nodes and their sockets.
const assemble = (drafts: ReadonlyArray<Draft>, graph: Graph.DirectedGraph<string, ApiGraph.Wire>): EditorWorkflow => {
  const ids = editorIds(Array.map(drafts, ({ id }) => id))
  const editorId = (id: string): number => ids.get(id) ?? 0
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
      const link = Option.map(from, ([source, output]) => {
        const linkId = links.length + 1
        const linkType = Option.match(
          Option.flatMap(Option.fromUndefinedOr(specOf.get(source)), (spec) => Array.get(spec.outputs, output)),
          { onNone: () => "*", onSome: (each) => each.type }
        )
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
    last_node_id: Array.reduce(Array.fromIterable(ids.values()), 0, (last, each) => Math.max(last, each)),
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
  control: NodeSpec.ControlMode
): Result.Result<EditorWorkflow, Array.NonEmptyReadonlyArray<Problem>> => {
  const links = ApiGraph.fromNodes(workflow)
  const [drafts, nodeProblems] = Array.separate(
    Array.map(Record.toEntries(workflow), ([id, node]) =>
      Record.has(virtual, node.class_type)
        ? Result.fail(Array.of(Problem.cases.EditorOnlyClass.make({ node: id, classType: node.class_type })))
        : Option.match(Record.get(specs, node.class_type), {
            onNone: () =>
              Result.fail(Array.of(Problem.cases.UnknownNodeClass.make({ node: id, classType: node.class_type }))),
            onSome: (spec) => draftNode(id, node, spec, control)
          })
    )
  )
  const problems = [...Array.flatten(nodeProblems), ...linkProblems(workflow, specs, links)]
  return Array.isReadonlyArrayNonEmpty(problems) ? Result.fail(problems) : Result.succeed(assemble(drafts, links.graph))
}

/**
 * Converts a workflow in the API format, such as one `Graph.build` makes or
 * a prompt ComfyUI ran, to the editor's format, with the `NodeSpec`s of its
 * classes, so that it can be opened and changed in ComfyUI's editor or saved
 * with `SaveWorkflow`. `toApi` gives the workflow back, but for the changes
 * below.
 *
 * - **Node ids.** The editor's are numbers. A node keeps an id that is a whole
 *   number (`"12"`); any other (`"sampler"`, a subgraph's `"12:5"`) gets the
 *   next free number after the largest kept, in the workflow's order, and
 *   `toApi` gives the node back under it.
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
 * editor makes when it queues, which `toApi` refuses too.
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
  const converted = editorOf(workflow, specs, virtual, options?.controlMode ?? "fixed")
  return yield* Effect.mapError(Effect.fromResult(converted), (problems) => new ConversionFailed({ problems }))
})

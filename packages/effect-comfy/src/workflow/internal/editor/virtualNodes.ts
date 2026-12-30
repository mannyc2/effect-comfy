/** The nodes that only the editor has, such as a Reroute, and what stands in for each. */
import { Array, Context, Option, Predicate, Record, Schema } from "effect"
import { type Node, NodeId } from "./model.ts"
import { filledPattern } from "./queuedValues.ts"

/**
 * What an editor-only node's output stands for.
 *
 * - `Follow`: whatever feeds input `input` of node `nodeId` in the graph that
 *   the handler was given (a Reroute follows its own input).
 * - `Value`: a value for the widget of an input it is linked to (a
 *   PrimitiveNode's). As in the editor, an input it reaches through another
 *   node, such as a Reroute or a subgraph's input, keeps its own widget's
 *   value.
 * - `Nothing`: the input it feeds keeps its widget value, or is left out.
 * - `Unresolved`: it cannot be followed, for `reason`, in this graph. The
 *   handler is then asked again with the graph around it, if there is one.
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
 * and the nodes of its graph, or of a graph around that (see `Unresolved`).
 *
 * @since 0.0.0
 * @category virtual nodes
 */
export type VirtualNode = (node: Node, slot: number, graph: ReadonlyArray<Node>) => Resolution

export const isList = Schema.is(Schema.Array(Schema.Unknown))

const firstWidgetValue = (node: Node): Option.Option<unknown> =>
  isList(node.widgets_values) ? Array.get(node.widgets_values, 0) : Option.none()

const followSameSlot: VirtualNode = (node, slot) => Resolution.cases.Follow.make({ nodeId: node.id, input: slot })

const nothing: VirtualNode = () => Resolution.cases.Nothing.make({})

// The property of a PrimitiveNode that has the editor fill in the patterns of its text.
const fillsPatterns = Schema.is(
  Schema.Struct({ properties: Schema.Struct({ "Run widget replace on values": Schema.Literal(true) }) })
)

/**
 * The handlers for the editor-only nodes of ComfyUI and of popular custom
 * nodes:
 *
 * - `Reroute`: passes its input through.
 * - `PrimitiveNode`: its value goes into the widgets it is linked to, but not
 *   a text whose patterns only the editor can fill in, when it queues.
 * - `Note`, `MarkdownNote`: text only.
 * - KJNodes' `SetNode` and `GetNode`: a GetNode reads what feeds the
 *   SetNode whose name widget matches its own, in its graph or one around it.
 *
 * @since 0.0.0
 * @category virtual nodes
 */
export const builtinVirtualNodes: Readonly<Record<string, VirtualNode>> = {
  Reroute: followSameSlot,
  PrimitiveNode: (node) =>
    Option.match(firstWidgetValue(node), {
      onNone: () => Resolution.cases.Nothing.make({}),
      onSome: (value) =>
        Option.match(fillsPatterns(node) && Predicate.isString(value) ? filledPattern(value) : Option.none(), {
          onNone: () => Resolution.cases.Value.make({ value }),
          onSome: (pattern) =>
            Resolution.cases.Unresolved.make({
              reason: `only the editor fills in the ${pattern} patterns of its PrimitiveNode's text, which has "Run widget replace on values" on`
            })
        })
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
export const restoredByName = (node: Node): Node =>
  node.widgets_values_named === undefined ? node : { ...node, widgets_values: Record.values(node.widgets_values_named) }

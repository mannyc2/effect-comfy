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

// Each export is documented where it is made, in `internal/editor/`, which has
// a file for each step of what is said above ("The editor's format" in
// docs/architecture.md lists them).

// The format, and reading it.
export {
  EditorWorkflow,
  InputSlot,
  Link,
  Node,
  NodeId,
  OutputSlot,
  Subgraph,
  SubgraphSlot
} from "./internal/editor/model.ts"
export { ConversionFailed } from "./internal/editor/conversionFailed.ts"
export { decode, settings } from "./internal/editor/reading.ts"
export { classTypes } from "./internal/editor/savedGraph.ts"

// What the conversion can be told of the editor.
export {
  builtinVirtualNodes,
  NamedValuesRestore,
  Resolution,
  type VirtualNode,
  VirtualNodes
} from "./internal/editor/virtualNodes.ts"

// A workflow as the editor has it open.
export { normalize } from "./internal/editor/openNodes.ts"
export { type NodeWidget } from "./internal/editor/nodeWidgets.ts"
export { widgets } from "./internal/editor/shownWidgets.ts"
export { type Part, pick } from "./internal/editor/pick.ts"

// To the API format and back.
export { toApi } from "./internal/editor/toApi.ts"
export { withValues } from "./internal/editor/withValues.ts"
export { fromApi, type FromApiOptions } from "./internal/editor/fromApi.ts"

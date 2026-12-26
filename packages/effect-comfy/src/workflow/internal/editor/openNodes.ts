/** The nodes of a workflow as the editor has them once it has opened it. */
import { Array, Effect, Option, Record, Result } from "effect"
import type * as NodeSpec from "../../NodeSpec.ts"
import { adopt, listedOn, type Places, propertiesOf, readsNames, valuesOf } from "./listedWidgets.ts"
import { type EditorWorkflow, type Node } from "./model.ts"
import { type Reading, readingWith } from "./nodeWidgets.ts"
import { linkedTo, settled } from "./opening.ts"
import { type SavedGraph } from "./savedGraph.ts"
import {
  entered,
  innermostFirst,
  inOrder,
  type Opening,
  type OpenInput,
  openInputs,
  reopened,
  withSockets
} from "./subgraphInputs.ts"
import { isList } from "./virtualNodes.ts"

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
export const withOpenNodes = (editor: EditorWorkflow, reading: Reading): EditorWorkflow =>
  openNodes(editor, reading).editor

// The same, with the places of the values of each subgraph's node, by its id.
export const openNodes = (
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

/** The widgets that the editor shows on each node of a workflow. */
import { Array, Effect, Option, Record, Result } from "effect"
import type * as NodeSpec from "../../NodeSpec.ts"
import { type Definition, load, shownAt } from "./flatGraph.ts"
import { type EditorWorkflow, type Node } from "./model.ts"
import { type NodeWidget, readingWith, widgetsOn } from "./nodeWidgets.ts"
import { withOpenNodes } from "./openNodes.ts"
import { decodeLabel, renamed, settled } from "./opening.ts"
import { unfoldedWidgets } from "./subgraphInputs.ts"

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

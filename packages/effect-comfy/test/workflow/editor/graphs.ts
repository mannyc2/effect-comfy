/**
 * Workflows in the editor's format, for the tests of `EditorWorkflow`: made
 * from nodes that name what feeds them, so no test numbers its links.
 */
import { Array, Effect, Option, Predicate, Record, Schema } from "effect"
import { EditorWorkflow, NodeSpec } from "../../../src/workflow/index.ts"
import { objectInfo } from "../../../src/testing/Samples.ts"

/** Output `slot` of a node, or input `slot` of the subgraph around (`outside`). */
export type From = readonly [node: number, slot: number]

/** The node id under which a subgraph's nodes read its inputs. */
export const outside = -10

/** An input's socket, unlinked when nothing feeds it. `widget` for one beside a widget. */
export interface Socket {
  readonly type: string
  readonly from?: From
  readonly widget?: true
}

export const socket = (type: string, from?: From): Socket => ({ type, ...(from === undefined ? {} : { from }) })
export const widget = (type: string, from?: From): Socket => ({ ...socket(type, from), widget: true })

export interface Node {
  readonly type: string
  /** `muted`, `bypassed`, or active. */
  readonly mode?: number
  readonly inputs?: Readonly<Record<string, Socket>>
  /** The type of each output. */
  readonly outputs?: ReadonlyArray<string>
  /** The values of its widgets: in their order, or by their names in an object, as some node packs save them. */
  readonly values?: ReadonlyArray<unknown> | Readonly<Record<string, unknown>>
  /** The values that it saved by name too. */
  readonly named?: Readonly<Record<string, unknown>>
}

export const muted = 2
export const bypassed = 4

/** Nodes by id. As a list, for a file whose nodes share an id or are not in the order of their ids. */
type Nodes = Readonly<Record<number, Node>> | ReadonlyArray<readonly [id: number, node: Node]>

interface SavedLink {
  readonly id: number
  readonly origin: number
  readonly originSlot: number
  readonly target: number
  readonly targetSlot: number
  readonly type: string
}

const saved = (nodes: Nodes, firstLink: number) => {
  const links: Array<SavedLink> = []
  const written = Array.map(
    Predicate.isIterable(nodes)
      ? nodes
      : Array.map(Record.toEntries(nodes), ([id, node]) => [Number(id), node] as const),
    ([target, { inputs = {}, mode, named, outputs = [], type, values }]) => {
      return {
        id: target,
        type,
        ...(mode === undefined ? {} : { mode }),
        inputs: Array.map(Record.toEntries(inputs), ([name, input], targetSlot) => {
          if (input.from !== undefined) {
            const [origin, originSlot] = input.from
            links.push({ id: firstLink + links.length, origin, originSlot, target, targetSlot, type: input.type })
          }
          return {
            name,
            type: input.type,
            link: input.from === undefined ? null : firstLink + links.length - 1,
            ...(input.widget === true ? { widget: { name } } : {})
          }
        }),
        outputs: Array.map(outputs, (output) => ({ name: output, type: output })),
        ...(values === undefined ? {} : { widgets_values: values }),
        ...(named === undefined ? {} : { widgets_values_named: named })
      }
    }
  )
  return { nodes: written, links }
}

/** A subgraph's definition: what its nodes read from `outside`, and which output each of its own passes on. */
export const subgraph = (
  id: string,
  inputs: Readonly<Record<string, string>>,
  outputs: Readonly<Record<string, readonly [type: string, from: From]>>,
  nodes: Nodes
) => {
  const inner = saved(nodes, 1)
  const out = Array.map(Record.values(outputs), ([type, [origin, originSlot]], targetSlot): SavedLink => ({
    id: 1000 + targetSlot,
    origin,
    originSlot,
    target: -20,
    targetSlot,
    type
  }))
  return {
    id,
    inputs: Array.map(Record.toEntries(inputs), ([name, type]) => ({ name, type })),
    outputs: Array.map(Record.toEntries(outputs), ([name, [type]]) => ({ name, type })),
    nodes: inner.nodes,
    links: Array.map([...inner.links, ...out], (link) => ({
      id: link.id,
      origin_id: link.origin,
      origin_slot: link.originSlot,
      target_id: link.target,
      target_slot: link.targetSlot,
      type: link.type
    }))
  }
}

/** The workflow of these nodes, by id, and of the subgraphs that some of them are. */
export const workflowOf = (nodes: Nodes, subgraphs: ReadonlyArray<ReturnType<typeof subgraph>> = []) => {
  const root = saved(nodes, 1)
  return {
    nodes: root.nodes,
    links: Array.map(root.links, (link) => [
      link.id,
      link.origin,
      link.originSlot,
      link.target,
      link.targetSlot,
      link.type
    ]),
    ...(Array.isReadonlyArrayEmpty(subgraphs) ? {} : { definitions: { subgraphs } })
  }
}

/** The classes of `Samples.objectInfo`. */
export const samples = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(
  Effect.map((info) => NodeSpec.fromObjectInfo(info)),
  Effect.orDie
)

/** Inputs as `/object_info` declares them. */
export type Inputs = Readonly<Record<string, unknown>>

/** What else a class can declare. */
export interface Declared {
  readonly optional?: Inputs
  readonly output?: ReadonlyArray<string>
  /** Whether it saves or shows a result, which a template needs. */
  readonly output_node?: true
  /** `custom_nodes.*` for a node pack's: ComfyUI's own classes have their widgets from the editor alone. */
  readonly python_module?: string
}

/** The class of a node pack. */
export const pack: Declared = { python_module: "custom_nodes.example" }

/** A class with these required inputs. */
export const classOf = (classType: string, required: Inputs, { optional = {}, output = [], ...rest }: Declared = {}) =>
  Schema.decodeEffect(NodeSpec.NodeDefinition)({
    ...rest,
    name: classType,
    output,
    input: { required, optional }
  }).pipe(
    Effect.map((definition) => NodeSpec.fromDefinition(classType, definition)),
    Effect.orDie
  )

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

/** What each node sends, by its id, once the editor queues the workflow. */
export const sent = Effect.fnUntraced(function* (workflow: unknown, specs?: Specs) {
  const editor = yield* EditorWorkflow.decode(workflow)
  const api = yield* EditorWorkflow.toApi(editor, specs ?? (yield* samples))
  return Record.map(api, ({ inputs }) => inputs)
})

/** What is wrong with a workflow that cannot be converted. */
export const problemsOf = (workflow: unknown, specs?: Specs) =>
  Effect.map(Effect.flip(sent(workflow, specs)), (error) => error.problems)

/** A widget as a node shows it: its name, its value, and what is done to that after each run. */
export type Shown = readonly [name: string, value: unknown, control: string | null]

/** What each node shows, by its id, when the editor opens the workflow. */
export const shown = Effect.fnUntraced(function* (workflow: unknown, specs?: Specs) {
  const editor = yield* EditorWorkflow.decode(workflow)
  const found = yield* EditorWorkflow.widgets(editor, specs ?? (yield* samples))
  return Record.map(found, (widgets) =>
    Array.map(widgets, ({ control, name, value }): Shown => [name, Option.getOrNull(value), Option.getOrNull(control)])
  )
})

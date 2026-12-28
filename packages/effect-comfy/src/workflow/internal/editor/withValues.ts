/** The values of an API workflow, written back into the saved one. */
import { Array, Effect, Equal, Graph, Option, Predicate, Record, Result } from "effect"
import type { ApiNode } from "../../ApiWorkflow.ts"
import * as ApiGraph from "../../../internal/apiGraph.ts"
import type * as NodeSpec from "../../NodeSpec.ts"
import { type Held, Vertex } from "./flatGraph.ts"
import { type Conversion, Source } from "./links.ts"
import { decodeSetAside, encodeSetAside, type Places, propertiesOf, quarantine } from "./listedWidgets.ts"
import { type EditorWorkflow, type Node } from "./model.ts"
import {
  classOf,
  positional,
  readAs,
  type Reading,
  readingWith,
  readOn,
  savedEntries,
  withoutForced
} from "./nodeWidgets.ts"
import { settled } from "./opening.ts"
import { ConversionFailed } from "./conversionFailed.ts"
import { WorkflowProblem } from "../../WorkflowProblem.ts"
import { holdingFor, unwrapList } from "./queuedValues.ts"
import { typeName } from "./savedGraph.ts"
import { convert, feedingInput, slotType } from "./toApi.ts"
import { Saved } from "./widgetLayout.ts"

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
const otherNodes = (one: ApiNodes, other: ApiNodes): ReadonlyArray<WorkflowProblem> =>
  Array.filterMap(Record.toEntries({ ...other, ...one }), ([nodeId, { class_type: classType }]) =>
    Array.every([one, other], (nodes) =>
      Option.exists(Record.get(nodes, nodeId), (node) => node.class_type === classType)
    )
      ? Result.failVoid
      : Result.succeed(
          WorkflowProblem.cases.Unplaceable.make({
            nodeId,
            classType,
            input: "class_type",
            reason: "the saved workflow has another node there, or none"
          })
        )
  )

// The inputs that two workflows in the API format do not send alike.
const differing = (one: ApiNodes, other: ApiNodes): ReadonlyArray<ApiGraph.Input> =>
  Array.flatMap(Record.toEntries({ ...other, ...one }), ([nodeId, { class_type: classType }]) => {
    const [a, b] = Array.map([one, other], (nodes) =>
      Option.getOrElse(
        Option.map(Record.get(nodes, nodeId), ({ inputs }) => inputs),
        (): ApiNode["inputs"] => ({})
      )
    )
    return Array.filterMap(Array.dedupe([...Record.keys(a ?? {}), ...Record.keys(b ?? {})]), (input) =>
      Equal.equals(Record.get(a ?? {}, input), Record.get(b ?? {}, input))
        ? Result.failVoid
        : Result.succeed({ nodeId, classType, input })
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
  const refused = new Map<string, WorkflowProblem>()
  for (const at of changed) {
    const { input, nodeId: id } = at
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
        refused.set(`${id}.${input}`, WorkflowProblem.cases.QueueTimeValue.make({ ...at, reason: holds.failure }))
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
      (at) =>
        refused.get(`${at.nodeId}.${at.input}`) ??
        WorkflowProblem.cases.Unplaceable.make({
          ...at,
          reason: "the saved workflow has no widget that holds the value of this input alone"
        })
    )
  ]
  return Array.isReadonlyArrayNonEmpty(problems) ? yield* new ConversionFailed({ problems }) : after
})

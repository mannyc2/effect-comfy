/** From the editor's format to the API format. */
import { Array, type Data, Effect, Graph, HashSet, Option, Predicate, Record, Result } from "effect"
import type { ApiNode } from "../../ApiWorkflow.ts"
import { restoredValue } from "../restoredValue.ts"
import * as NodeSpec from "../../NodeSpec.ts"
import { addedWidgets, drawnIn, Sends } from "./drawnWidgets.ts"
import { flatten, load, orProblems, Vertex } from "./flatGraph.ts"
import { type Conversion, feeding, feedsOf, isFromSubgraph, noSource, soughtType, Source } from "./links.ts"
import { type EditorWorkflow, type InputSlot } from "./model.ts"
import {
  leaves,
  type Read,
  type Reading,
  readingWith,
  readWidgets,
  savedNames,
  shipsWithComfyUI
} from "./nodeWidgets.ts"
import { openNodes } from "./openNodes.ts"
import { isUnder, settled, widgetOf } from "./opening.ts"
import { ConversionFailed } from "./conversionFailed.ts"
import { WorkflowProblem } from "../../WorkflowProblem.ts"
import { queued, wrapList } from "./queuedValues.ts"
import { BYPASSED, isGroupNodeType, MUTED, typeName } from "./savedGraph.ts"
import { Saved, widgetsOf } from "./widgetLayout.ts"

type ApiInput = readonly [name: string, value: unknown]

export const slotType = (input: InputSlot, slot: NodeSpec.InputSlot): string =>
  Predicate.isString(input.type) ? input.type : NodeSpec.socketType(slot)

// What feeds `input` of a node, which has this type. A PrimitiveNode's value
// goes into the input's widget, so an input with none, a socket, takes nothing
// from it.
export const feedingInput = (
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
): Result.Result<readonly [string, ApiNode], Array.NonEmptyReadonlyArray<WorkflowProblem>> => {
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
  const value = (slot: NodeSpec.InputSlot, raw: unknown): Result.Result<unknown, WorkflowProblem> =>
    Result.mapBoth(queued(spec.classType, slot, raw), {
      onSuccess: (sent) => wrapList(sent),
      onFailure: (reason) =>
        WorkflowProblem.cases.QueueTimeValue.make({ nodeId: id, classType: spec.classType, input: slot.name, reason })
    })
  // Input `name` read from what feeds it: a link, a value that a PrimitiveNode
  // or a subgraph's widget gives, as `read` has it, or `otherwise` when nothing does.
  const fromSource = (
    name: string,
    source: Source,
    read: (given: unknown, from: "Value" | "Promoted") => Result.Result<unknown, WorkflowProblem>,
    otherwise: () => Option.Option<Result.Result<unknown, WorkflowProblem>>
  ): Option.Option<Result.Result<ApiInput, WorkflowProblem>> =>
    Option.map(
      Source.$match(source, {
        Output: ({ node: origin, slot }) => Option.some(Result.succeed<unknown>([origin, slot])),
        Value: ({ _tag, found }) => Option.some(read(found.value, _tag)),
        Promoted: ({ _tag, found }) => Option.some(read(found.value, _tag)),
        Nothing: () => otherwise(),
        Failed: ({ reason }) =>
          Option.some(
            Result.fail(
              WorkflowProblem.cases.Unresolved.make({ nodeId: id, classType: spec.classType, input: name, reason })
            )
          )
      }),
      (result) => Result.map(result, (resolved): ApiInput => [name, resolved])
    )
  // What a widget sends, by what it is, unless it works its value out from
  // the others (`computed` below); `holds` reads the value it holds.
  const sending = (
    name: string,
    sends: Sends,
    holds: () => Option.Option<Result.Result<unknown, WorkflowProblem>>
  ): Option.Option<Result.Result<unknown, WorkflowProblem>> =>
    Sends.$match(sends, {
      Held: holds,
      Fixed: ({ value: own }) => Option.some(Result.succeed(wrapList(own))),
      Computed: () => Option.none(),
      Nothing: () => Option.none(),
      QueueTime: ({ reason }) =>
        Option.some(
          Result.fail(
            WorkflowProblem.cases.QueueTimeValue.make({ nodeId: id, classType: spec.classType, input: name, reason })
          )
        )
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
        (given, from) => {
          const restored = restoredValue(slot, given)
          // The editor rewrites no value of a subgraph's widget as it queues.
          return from === "Promoted" ? Result.succeed(wrapList(restored)) : value(slot, restored)
        },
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
): Result.Result<Record<string, ApiNode>, Array.NonEmptyReadonlyArray<WorkflowProblem>> => {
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
                Result.fail(
                  Array.of(WorkflowProblem.cases.UnknownNodeClass.make({ nodeId: id, classType: node.type }))
                ),
              onSome: (spec) => convertNode(conversion, vertex, found, spec)
            })
          )
        }
      })
    )
  )
  return orProblems(Record.fromEntries(nodes), Array.flatten(problems))
}

// The definitions stay in the file (`extra.groupNodes`) once no node is made of
// them, so they do not say that there is a group node.
const usesGroupNodes = ({ definitions, nodes }: EditorWorkflow): boolean =>
  Array.some([{ nodes }, ...(definitions?.subgraphs ?? [])], (graph) =>
    Array.some(graph.nodes, ({ type }) => isGroupNodeType(type))
  )

// A workflow in the API format, and what it was read from.
export const convert = (editor: EditorWorkflow, reading: Reading) => {
  if (usesGroupNodes(editor)) {
    return Effect.fail(new ConversionFailed({ problems: [WorkflowProblem.cases.GroupNodes.make({})] }))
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

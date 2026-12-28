/**
 * ComfyUI's API format: the workflow `POST /api/prompt` takes, which
 * Export (API) writes and a saved image's `prompt` chunk holds. Each key is
 * a node id, and each value a node: `{ class_type, inputs, _meta }`. An input
 * is either a value or a link, `[nodeId, outputSlot]`.
 *
 * The functions here read and change a workflow's nodes without a server: find nodes, follow a link, keep only what some nodes need, set
 * inputs, and compare two workflows node by node. None of them changes the
 * workflow it is given.
 *
 * @since 0.0.0
 */
import { Array, Equal, HashMap, HashSet, Option, Order, Predicate, Record, Result, Schema } from "effect"
import * as ApiGraph from "../internal/apiGraph.ts"
import * as Format from "./internal/format.ts"
import { titleOf } from "./internal/inputNames.ts"

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

// Tools other than ComfyUI write `null` for a title or a `_meta` they do not have.
const Meta = Schema.StructWithRest(Schema.Struct({ title: Schema.optional(Schema.NullOr(Schema.String)) }), Rest)

/**
 * One node of an API-format workflow. Keys besides `class_type`, `inputs` and
 * `_meta.title` are kept as they are.
 *
 * @since 0.0.0
 * @category models
 */
export const ApiNode = Schema.StructWithRest(
  Schema.Struct({
    class_type: Schema.String.annotateKey({
      messageMissingKey: "This node has no class_type, which ComfyUI leaves out for a node that it does not have"
    }),
    inputs: Schema.Record(Schema.String, Schema.Unknown),
    _meta: Schema.optional(Schema.NullOr(Meta))
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type ApiNode = typeof ApiNode.Type

/**
 * A workflow in ComfyUI's API format: a node by each id. Only its shape is
 * checked, so a node of a class the server lacks, or with an input ComfyUI
 * would refuse, is one: ComfyUI reports what is wrong with it.
 *
 * A file that may be in the editor's format is read with `Workflow.decode`.
 *
 * A value that JSON has no word for is sent as `JSON.stringify` writes it: an
 * input whose value is `undefined` is left out, and `NaN` is `null`.
 *
 * @since 0.0.0
 * @category models
 */
export const ApiWorkflow = Format.workflowOf("api", Schema.Record(Schema.String, ApiNode))

/**
 * @since 0.0.0
 * @category models
 */
export type ApiWorkflow = typeof ApiWorkflow.Type

/**
 * A node that a link reads from: its id, the node, and which of its outputs
 * the link reads.
 *
 * @since 0.0.4
 * @category models
 */
export interface LinkSource {
  readonly id: string
  readonly node: ApiNode
  readonly slot: number
}

/**
 * What `findSingle` fails with when its filter keeps no node, or several:
 * the ids of the nodes it keeps.
 *
 * @since 0.0.4
 * @category errors
 */
export class SingleNodeNotFound extends Schema.TaggedError<SingleNodeNotFound, { readonly brand: unique symbol }>()(
  "SingleNodeNotFound",
  { ids: Schema.Array(Schema.String) }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return Array.match(this.ids, {
      onEmpty: () => "no node matches",
      onNonEmpty: (ids) => `${ids.length} nodes match, not one: ${Array.join(ids, ", ")}`
    })
  }
}

/**
 * What `prune` and `patch` fail with when they name nodes the workflow does
 * not have: their ids.
 *
 * @since 0.0.4
 * @category errors
 */
export class UnknownNodes extends Schema.TaggedError<UnknownNodes, { readonly brand: unique symbol }>()(
  "UnknownNodes",
  { ids: Schema.NonEmptyArray(Schema.String) }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return `the workflow has no node ${Array.join(this.ids, ", ")}`
  }
}

// Fails with the ids among `ids` that `workflow` does not have, each once.
const unknownIn = (workflow: ApiWorkflow, ids: ReadonlyArray<string>): Result.Result<void, UnknownNodes> => {
  const unknown = Array.dedupe(Array.filter(ids, (id) => !Record.has(workflow, id)))
  return Array.isReadonlyArrayNonEmpty(unknown) ? Result.fail(new UnknownNodes({ ids: unknown })) : Result.void
}

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

/**
 * The class of each node, each class once, in the workflow's order.
 *
 * **Example** (Listing the classes a workflow needs)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * ApiWorkflow.classTypes(Samples.upscale) // => ["LoadImage", "ImageScaleBy", "SaveImage"]
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const classTypes = (workflow: ApiWorkflow): ReadonlyArray<string> =>
  Array.dedupe(Array.map(Record.values(workflow), (node) => node.class_type))

/**
 * Which nodes `findNodes` keeps: those of a class, or of one of several
 * classes, and those with a title (`_meta.title`); both when both are given,
 * every node when neither is. Or those a function keeps.
 *
 * @since 0.0.4
 * @category reading
 */
export type NodeFilter =
  | {
      readonly classType?: string | ReadonlyArray<string> | undefined
      readonly title?: string | undefined
    }
  | ((node: ApiNode, id: string) => boolean)

const keeps = (filter: NodeFilter, node: ApiNode, id: string): boolean => {
  if (Predicate.isFunction(filter)) {
    return filter(node, id)
  }
  const { classType, title } = filter
  return (
    (Predicate.isUndefined(classType) ||
      (Predicate.isString(classType) ? node.class_type === classType : Array.contains(classType, node.class_type))) &&
    (Predicate.isUndefined(title) || titleOf(node) === title)
  )
}

/**
 * The nodes a filter keeps, as `[id, node]` pairs in the workflow's order.
 *
 * **Example** (Finding the text encoders, and the node that takes 20 steps)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const workflow = Samples.txt2img
 *
 * ApiWorkflow.findNodes(workflow, { classType: "CLIPTextEncode" }).map(([id]) => id) // => ["6", "7"]
 * ApiWorkflow.findNodes(workflow, { title: "Negative" }).map(([id]) => id) // => ["7"]
 * ApiWorkflow.findNodes(workflow, (node) => node.inputs["steps"] === 20).map(([id]) => id) // => ["3"]
 * ```
 *
 * @since 0.0.4
 * @category reading
 */
export const findNodes = (
  workflow: ApiWorkflow,
  filter: NodeFilter
): ReadonlyArray<readonly [id: string, node: ApiNode]> =>
  Array.filter(Record.toEntries(workflow), ([id, node]) => keeps(filter, node, id))

/**
 * The one node a filter keeps, as an `[id, node]` pair. When it keeps none,
 * or several, it fails with `SingleNodeNotFound`, which names them: code
 * that reads "the sampler" of a workflow learns that there is none, or which
 * ones there are.
 *
 * **Example** (Reading the seed of the one sampler)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const workflow = Samples.txt2img
 * const [id, sampler] = Result.getOrThrow(ApiWorkflow.findSingle(workflow, { classType: "KSampler" }))
 *
 * id // => "3"
 * sampler.inputs["seed"] // => 156680208700286
 *
 * const encoders = ApiWorkflow.findSingle(workflow, { classType: "CLIPTextEncode" })
 * Result.isFailure(encoders) ? encoders.failure.message : "" // => "2 nodes match, not one: 6, 7"
 * ```
 *
 * @since 0.0.4
 * @category reading
 */
export const findSingle = (
  workflow: ApiWorkflow,
  filter: NodeFilter
): Result.Result<readonly [id: string, node: ApiNode], SingleNodeNotFound> => {
  const found = findNodes(workflow, filter)
  const [first] = found
  return first !== undefined && found.length === 1
    ? Result.succeed(first)
    : Result.fail(new SingleNodeNotFound({ ids: Array.map(found, ([id]) => id) }))
}

/**
 * The node a link reads from, when `value` is a link (`[nodeId,
 * outputSlot]`) to a node the workflow has. Any other value, a link to a
 * node it lacks included, gives none.
 *
 * **Example** (Following the sampler's model to its loader)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const workflow = Samples.txt2img
 * const sampler = workflow["3"]?.inputs ?? {}
 * const model = ApiWorkflow.followLink(workflow, sampler["model"])
 *
 * Option.map(model, ({ id, node, slot }) => [id, node.class_type, slot]) // => Option.some(["4", "CheckpointLoaderSimple", 0])
 * ApiWorkflow.followLink(workflow, sampler["seed"]) // => Option.none()
 * ```
 *
 * @since 0.0.4
 * @category reading
 */
export const followLink = (workflow: ApiWorkflow, value: unknown): Option.Option<LinkSource> =>
  ApiGraph.isLink(value)
    ? Option.map(Record.get(workflow, value[0]), (node) => ({ id: value[0], node, slot: value[1] }))
    : Option.none()

// -----------------------------------------------------------------------------
// Editing
// -----------------------------------------------------------------------------

/**
 * The nodes in `keep`, and every node they read from through any number of
 * links, in the workflow's order: what ComfyUI runs to give `keep`'s
 * results. Build a large workflow, then keep the output nodes a run wants
 * (`Graph.nodeId` gives their ids). The nodes are kept as they are, so a
 * link to a node the workflow lacks stays as it was. An id in `keep` that the
 * workflow lacks fails with `UnknownNodes`, rather than keeping less than
 * the caller asked for.
 *
 * **Example** (Keeping one of two saved images)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * // 1 loads a photo, 2 scales it, 3 saves the scaled one and 4 the photo.
 * const workflow = Samples.upscale
 *
 * Object.keys(Result.getOrThrow(ApiWorkflow.prune(workflow, ["3"]))) // => ["1", "2", "3"]
 * Object.keys(Result.getOrThrow(ApiWorkflow.prune(workflow, ["4"]))) // => ["1", "4"]
 * Result.isFailure(ApiWorkflow.prune(workflow, ["5"])) // => true
 * ```
 *
 * @since 0.0.4
 * @category editing
 */
export const prune = (
  workflow: ApiWorkflow,
  keep: ReadonlyArray<string>
): Result.Result<Record<string, ApiNode>, UnknownNodes> =>
  Result.map(unknownIn(workflow, keep), () => {
    const kept = HashSet.fromIterable(ApiGraph.upstream(ApiGraph.fromNodes(workflow).graph, keep))
    return Record.filter(workflow, (_, id) => HashSet.has(kept, id))
  })

/**
 * What `patch` changes in one node: inputs to set, by name, and its title
 * (`_meta.title`). An input or a title given as `undefined` is removed.
 *
 * @since 0.0.4
 * @category editing
 */
export interface NodePatch {
  readonly inputs?: Readonly<Record<string, unknown>> | undefined
  readonly title?: string | undefined
}

// What an input holds for `value`: ComfyUI reads any list as a link, so a list
// that is none is sent wrapped, as the editor sends one. One of a text and any
// number stays as it is, since it reads as a link there too. On an input its
// class has, ComfyUI refuses a link to no node when it is queued, while one in a
// `__value__` ends its worker.
const toInput = (value: unknown): unknown =>
  Array.isArray(value) && !ApiGraph.readsAsLink(value) ? { __value__: value } : value

const patchNode = (node: ApiNode, change: NodePatch): ApiNode => {
  const inputs = Record.filter(
    { ...node.inputs, ...Record.map(change.inputs ?? {}, (value) => toInput(value)) },
    (value) => Predicate.isNotUndefined(value)
  )
  if (!Predicate.hasProperty(change, "title")) {
    return { ...node, inputs }
  }
  const { _meta: meta, ...rest } = node
  const { title: _, ...others } = meta ?? {}
  const kept = Predicate.isUndefined(change.title) ? others : { ...others, title: change.title }
  // A node without a title and nothing else in `_meta` goes without it, as
  // an export without titles writes one.
  return Record.isEmptyRecord(kept) ? { ...rest, inputs } : { ...rest, inputs, _meta: kept }
}

/**
 * Changes the inputs and titles of nodes the workflow has, by id. An input
 * keeps its place when it is set and goes last when it is new. A list of one
 * text and one number is a link, `[nodeId, outputSlot]`, as ComfyUI reads one,
 * and any other list is sent as `{ "__value__": [...] }`, as `Graph` sends it,
 * since ComfyUI would read a bare list as a link (an object, a wrapped list
 * among them, is set as it is). Nothing checks that a link names a node the
 * workflow has; `Template.make` reports one that does not. A patch for a node
 * the workflow lacks fails with `UnknownNodes`, rather than changing nothing.
 *
 * **Example** (Setting a seed, dropping an input and naming the sampler)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const workflow = Samples.txt2img
 * const patched = Result.getOrThrow(
 *   ApiWorkflow.patch(workflow, { "3": { inputs: { seed: 5, denoise: undefined }, title: "Sampler" } })
 * )
 *
 * patched["3"]?.inputs["seed"] // => 5
 * Object.hasOwn(patched["3"]?.inputs ?? {}, "denoise") // => false
 * patched["3"]?._meta // => { title: "Sampler" }
 * workflow["3"]?.inputs["seed"] // => 156680208700286
 * ```
 *
 * **Example** (Setting a list and a link)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const workflow = Samples.upscale
 * const patched = Result.getOrThrow(ApiWorkflow.patch(workflow, { "4": { inputs: { images: ["2", 0], sizes: [1, 2] } } }))
 *
 * patched["4"]?.inputs // => { images: ["2", 0], filename_prefix: "small", sizes: { __value__: [1, 2] } }
 * ```
 *
 * **Example** (Setting the seed of the one sampler, failing when there is none or several)
 *
 * ```ts import.meta.vitest
 * import { Result } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const reseed = (workflow: ApiWorkflow.ApiWorkflow, seed: number) =>
 *   Result.gen(function* () {
 *     const [id] = yield* ApiWorkflow.findSingle(workflow, { classType: "KSampler" })
 *     return yield* ApiWorkflow.patch(workflow, { [id]: { inputs: { seed } } })
 *   })
 *
 * const workflow = Samples.txt2img
 *
 * Result.map(reseed(workflow, 5), (patched) => patched["3"]?.inputs["seed"]) // => Result.succeed(5)
 * Result.isFailure(reseed(Samples.upscale, 5)) // => true
 * ```
 *
 * @since 0.0.4
 * @category editing
 */
export const patch = (
  workflow: ApiWorkflow,
  patches: Readonly<Record<string, NodePatch>>
): Result.Result<Record<string, ApiNode>, UnknownNodes> =>
  Result.map(unknownIn(workflow, Record.keys(patches)), () =>
    Record.map(workflow, (node, id) =>
      Option.match(Record.get(patches, id), {
        onNone: () => node,
        onSome: (change) => patchNode(node, change)
      })
    )
  )

// -----------------------------------------------------------------------------
// Comparing
// -----------------------------------------------------------------------------

/**
 * An input that `diff` found changed: its value before and after, each left
 * out where the node does not have the input. A link is given as each
 * workflow holds it, `[nodeId, outputSlot]` with that workflow's ids.
 *
 * @since 0.0.4
 * @category comparing
 */
export const InputChange = Schema.Struct({
  input: Schema.String,
  before: Schema.optionalKey(Schema.Unknown),
  after: Schema.optionalKey(Schema.Unknown)
})

/**
 * @since 0.0.4
 * @category comparing
 */
export type InputChange = typeof InputChange.Type

/**
 * A node of both workflows that `diff` found changed: its id in each, its
 * class, its title before and after when that changed, and the inputs that
 * changed.
 *
 * @since 0.0.4
 * @category comparing
 */
export const NodeChange = Schema.Struct({
  before: Schema.String,
  after: Schema.String,
  classType: Schema.String,
  title: Schema.optionalKey(
    Schema.Struct({ before: Schema.optionalKey(Schema.String), after: Schema.optionalKey(Schema.String) })
  ),
  inputs: Schema.Array(InputChange)
})

/**
 * @since 0.0.4
 * @category comparing
 */
export type NodeChange = typeof NodeChange.Type

/**
 * What `diff` found between two workflows.
 *
 * - `paired`: each node of `before` that `after` has too, with its id in
 *   each, changed or not, in `before`'s order.
 * - `changed`: those of the paired nodes that changed, in the same order.
 * - `added`: the nodes only `after` has, by id, in its order.
 * - `removed`: the nodes only `before` has, by id, in its order.
 *
 * @since 0.0.4
 * @category comparing
 */
export const Diff = Schema.Struct({
  paired: Schema.Array(Schema.Struct({ before: Schema.String, after: Schema.String })),
  changed: Schema.Array(NodeChange),
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String)
})

/**
 * @since 0.0.4
 * @category comparing
 */
export type Diff = typeof Diff.Type

type Entry = readonly [id: string, node: ApiNode]

// One workflow as `diff` reads it: its nodes, in an order where each comes
// after the nodes it reads from, the loop each is in, and the links that read
// each node.
interface Side {
  readonly nodes: ApiWorkflow
  readonly sorted: ReadonlyArray<Entry>
  readonly loopOf: Readonly<Record<string, number>>
  readonly readers: Readonly<Record<string, ReadonlyArray<ApiGraph.Link>>>
}

const sideOf = (nodes: ApiWorkflow): Side => {
  const { graph, links } = ApiGraph.fromNodes(nodes)
  const { ids, loopOf } = ApiGraph.sourcesFirst(graph)
  return {
    nodes,
    sorted: Array.getSomes(Array.map(ids, (id) => Option.map(Record.get(nodes, id), (node): Entry => [id, node]))),
    loopOf,
    readers: Array.groupBy(links, (link) => link.source)
  }
}

// Numbers for each node, each the same for two nodes of either workflow when
// they are the same: of one class, with one title and equal values, and `up`
// when their links read the same outputs of nodes the same in turn, `down`
// when the same inputs of nodes the same in turn read them. `readers` is
// `down` without the node itself: what reads it, whatever its values.
// `looping` has the nodes in a loop and those that read from one in turn,
// whose `up` does not say which node of the loop a link reads.
interface Signatures {
  readonly up: ReadonlyMap<string, number>
  readonly down: ReadonlyMap<string, number>
  readonly readers: ReadonlyMap<string, number>
  readonly looping: ReadonlySet<string>
}

const byInput = Order.mapInput(Order.String, ([input]: readonly [string, unknown]) => input)

const byReader = Order.Tuple([Order.Number, Order.String, Order.String, Order.Number])

type Distance = readonly [links: number, values: number, readers: number]

const closest = Order.mapInput(
  Order.Tuple([Order.Number, Order.Number, Order.Number]),
  ([, distance]: readonly [string, Distance]) => distance
)

// Each node is numbered after the nodes its number stands for, those it reads
// from for `up` and those that read it for `down`, so a number stands for
// everything on that side of the node. A link within a loop, which ComfyUI
// refuses, counts by the class of the node at its other end, since no number
// for that node is known yet.
const signaturesOf = (sides: readonly [Side, Side]): readonly [Signatures, Signatures] => {
  // Keys compare by `Equal.equals`, so an object value is the same whatever
  // the order of its keys.
  let known = HashMap.empty<unknown, number>()
  const numberOf = (key: unknown): number => {
    const found = HashMap.get(known, key)
    if (Option.isSome(found)) {
      return found.value
    }
    const next = HashMap.size(known)
    known = HashMap.set(known, key, next)
    return next
  }
  const sign = (side: Side): Signatures => {
    const looped = (a: string, b: string) => Equal.equals(Record.get(side.loopOf, a), Record.get(side.loopOf, b))
    const classOf = (id: string) =>
      Option.getOrElse(
        Option.map(Record.get(side.nodes, id), (node) => node.class_type),
        () => ""
      )
    // Filled in order: each node reads the numbers of the nodes before it.
    const up = new Map<string, number>()
    const looping = new Set<string>()
    for (const [id, node] of side.sorted) {
      const inputs = Array.map(Array.sort(Record.toEntries(node.inputs), byInput), ([input, value]) => {
        if (!ApiGraph.isLink(value)) {
          return [input, "value", value]
        }
        const [source, slot] = value
        const signature = looped(source, id) ? undefined : up.get(source)
        if (Record.has(side.nodes, source) && (Predicate.isUndefined(signature) || looping.has(source))) {
          looping.add(id)
        }
        return !Record.has(side.nodes, source)
          ? [input, "missing", source, slot]
          : Predicate.isUndefined(signature)
            ? [input, "loop", classOf(source), slot]
            : [input, "link", signature, slot]
      })
      up.set(id, numberOf(["up", node.class_type, titleOf(node) ?? null, inputs]))
    }
    const down = new Map<string, number>()
    const read = new Map<string, number>()
    for (const [id, node] of Array.reverse(side.sorted)) {
      const values = Array.filter(
        Array.sort(Record.toEntries(node.inputs), byInput),
        ([, value]) => !ApiGraph.isLink(value)
      )
      const readers = Array.sort(
        Array.map(
          Option.getOrElse(Record.get(side.readers, id), () => []),
          (link) => {
            const signature = looped(link.nodeId, id) ? undefined : down.get(link.nodeId)
            return Predicate.isUndefined(signature)
              ? ([-1, classOf(link.nodeId), link.input, link.slot] as const)
              : ([signature, "", link.input, link.slot] as const)
          }
        ),
        byReader
      )
      down.set(id, numberOf(["down", node.class_type, titleOf(node) ?? null, values, readers]))
      read.set(id, numberOf(["readers", readers]))
    }
    return { up, down, readers: read, looping }
  }
  return [sign(sides[0]), sign(sides[1])]
}

// The nodes whose title no other node of the workflow has, by title.
const uniquelyTitled = (nodes: ApiWorkflow): Readonly<Record<string, Entry>> =>
  Record.filterMap(
    Array.groupBy(
      Array.filter(Record.toEntries(nodes), ([, node]) => Predicate.isNotUndefined(titleOf(node))),
      ([, node]) => titleOf(node) ?? ""
    ),
    (titled) => (titled.length === 1 ? Result.succeed(titled[0]) : Result.failVoid)
  )

const inputsOf = (nodes: ApiWorkflow, id: string): Readonly<Record<string, unknown>> =>
  Option.match(Record.get(nodes, id), { onNone: () => ({}), onSome: (node) => node.inputs })

// The text two nodes share when they are the same, `up` alone or both ways.
// Every node of a workflow is numbered, so none is unsigned.
const upIn = (signatures: Signatures, id: string): string => `${signatures.up.get(id) ?? "unsigned"}`

const bothIn = (signatures: Signatures, id: string): string =>
  `${upIn(signatures, id)} ${signatures.down.get(id) ?? "unsigned"}`

/**
 * What changed between two workflows, matching their nodes by what they are
 * rather than by id: a workflow whose nodes were renumbered, or built with
 * other `Graph` ids, is unchanged.
 *
 * Nodes pair in three steps:
 *
 * 1. Nodes that are the same pair first: of one class, with one title and
 *    equal values (`Equal.equals`, so an object's key order does not count),
 *    and with links that read the same output of nodes that are the same in
 *    turn. Several identical nodes pair in order, those that the same nodes
 *    read first, so that when one of them changed, the others pair with
 *    those left as they were.
 * 2. Of the rest, a node pairs with the node of the same class and title in
 *    the other workflow when no other node of either has that title.
 * 3. Then each node left, the nodes it reads from first, pairs with the
 *    node of its class left in `after` whose links differ from its own the
 *    least, since where a node sits in the workflow tells it apart better
 *    than its values; then the one whose values and title differ least; then
 *    one that the same nodes read; then the first.
 *
 * What is left is `added` or `removed`; a node whose class changed is both.
 * A link is unchanged when it reads the same output of a node paired with,
 * or the same as, the node it read before, whatever its id. A link to a node
 * its workflow lacks is compared as it is written. Nodes in a loop, which
 * ComfyUI refuses, are paired by the classes of the nodes they read from in
 * the loop, so a loop does not stop the comparison, and a link to one of them
 * is unchanged only when it reads the node paired with. Keys of a node
 * other than its class, title and inputs are not compared.
 *
 * **Example** (Comparing a workflow with a renumbered copy that loads another image)
 *
 * ```ts import.meta.vitest
 * import { ApiWorkflow } from "effect-comfy/workflow"
 *
 * const before = {
 *   "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
 *   "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
 * }
 * const after = {
 *   load: { class_type: "LoadImage", inputs: { image: "dog.png" } },
 *   save: { class_type: "SaveImage", inputs: { images: ["load", 0] } }
 * }
 * const changes = ApiWorkflow.diff(before, after)
 *
 * changes.paired // => [{ before: "1", after: "load" }, { before: "2", after: "save" }]
 * changes.changed // => [{ before: "1", after: "load", classType: "LoadImage", inputs: [{ input: "image", before: "cat.png", after: "dog.png" }] }]
 * ```
 *
 * @since 0.0.4
 * @category comparing
 */
export const diff = (before: ApiWorkflow, after: ApiWorkflow): Diff => {
  const beforeSide = sideOf(before)
  const afterSide = sideOf(after)
  const [signedBefore, signedAfter] = signaturesOf([beforeSide, afterSide])
  const same = (b: string, a: string): boolean =>
    upIn(signedBefore, b) === upIn(signedAfter, a) && !signedBefore.looping.has(b)
  // Filled as nodes pair, from `before`'s ids to `after`'s, and read as they
  // do: the third step compares links by the pairs that the nodes they read
  // from made before them.
  const pairs = new Map<string, string>()
  const taken = new Set<string>()
  const pair = (b: string, a: string) => {
    pairs.set(b, a)
    taken.add(a)
  }
  // Pairs two nodes of a loop, then the nodes the same inputs of theirs read,
  // and so on around it: alike nodes paired in order alone could make a loop
  // renumbered look rewired.
  const pairAround = (b: string, a: string) => {
    const waiting: Array<readonly [string, string]> = [[b, a]]
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      const [was, now] = next
      if (!pairs.has(was) && !taken.has(now) && upIn(signedBefore, was) === upIn(signedAfter, now)) {
        pair(was, now)
        for (const [input, link] of Record.toEntries(inputsOf(before, was))) {
          const other = Option.getOrUndefined(Record.get(inputsOf(after, now), input))
          if (ApiGraph.isLink(link) && ApiGraph.isLink(other)) {
            waiting.push([link[0], other[0]])
          }
        }
      }
    }
  }

  // 1. The same nodes, in order: first those that the same nodes read too,
  // so that when one of several identical nodes changed, the others pair with
  // those left as they were; then the rest.
  const pairInOrder = (keyOf: (signatures: Signatures, id: string) => string) => {
    const afterByKey = Array.groupBy(
      Array.filter(Record.keys(after), (a) => !taken.has(a)),
      (a) => keyOf(signedAfter, a)
    )
    const beforeByKey = Array.groupBy(
      Array.filter(Record.keys(before), (b) => !pairs.has(b)),
      (b) => keyOf(signedBefore, b)
    )
    for (const [key, group] of Record.toEntries(beforeByKey)) {
      for (const [b, a] of Array.zip(
        group,
        Option.getOrElse(Record.get(afterByKey, key), () => [])
      )) {
        if (signedBefore.looping.has(b)) {
          pairAround(b, a)
        } else {
          pair(b, a)
        }
      }
    }
  }
  pairInOrder((signatures, id) => bothIn(signatures, id))
  pairInOrder((signatures, id) => upIn(signatures, id))

  // 2. Nodes of one class whose title no other node has.
  const titledAfter = uniquelyTitled(after)
  for (const [title, [b, node]] of Record.toEntries(uniquelyTitled(before))) {
    const other = Record.get(titledAfter, title)
    if (Option.isSome(other) && !pairs.has(b) && !taken.has(other.value[0])) {
      const [a, otherNode] = other.value
      if (node.class_type === otherNode.class_type) {
        pair(b, a)
      }
    }
  }

  const sameLink = ([b, bSlot]: readonly [string, number], [a, aSlot]: readonly [string, number]): boolean => {
    if (bSlot !== aSlot) {
      return false
    }
    if (Record.has(before, b) && Record.has(after, a)) {
      return pairs.get(b) === a || same(b, a)
    }
    // A link to a node its workflow lacks has nothing to pair with.
    return !Record.has(before, b) && !Record.has(after, a) && b === a
  }
  const sameValue = (was: unknown, now: unknown): boolean =>
    ApiGraph.isLink(was) && ApiGraph.isLink(now)
      ? sameLink(was, now)
      : !ApiGraph.isLink(was) && !ApiGraph.isLink(now) && Equal.equals(was, now)
  const changesOf = (b: ApiNode, a: ApiNode): Pick<NodeChange, "title" | "inputs"> => {
    const inputs = Array.filterMap(Array.dedupe([...Record.keys(b.inputs), ...Record.keys(a.inputs)]), (input) => {
      const was = Record.get(b.inputs, input)
      const now = Record.get(a.inputs, input)
      return Option.isSome(was) && Option.isSome(now) && sameValue(was.value, now.value)
        ? Result.failVoid
        : Result.succeed<InputChange>({
            input,
            ...Option.match(was, { onNone: () => ({}), onSome: (value) => ({ before: value }) }),
            ...Option.match(now, { onNone: () => ({}), onSome: (value) => ({ after: value }) })
          })
    })
    const [wasTitle, nowTitle] = [titleOf(b), titleOf(a)]
    return wasTitle === nowTitle
      ? { inputs }
      : {
          title: {
            ...(Predicate.isUndefined(wasTitle) ? {} : { before: wasTitle }),
            ...(Predicate.isUndefined(nowTitle) ? {} : { after: nowTitle })
          },
          inputs
        }
  }
  // How far apart two nodes are: by the links that differ first, since where
  // a node sits in the workflow tells it apart better than its values, which
  // a caller changes more often; then by the values and the title; then by
  // whether the same nodes read them, which tells apart nodes that are alike
  // but feed different parts of the workflow.
  const distance = (b: string, wasNode: ApiNode, a: string, nowNode: ApiNode): Distance => {
    const { title, inputs } = changesOf(wasNode, nowNode)
    const links = Array.countBy(inputs, (change) => ApiGraph.isLink(change.before) || ApiGraph.isLink(change.after))
    const readers = signedBefore.readers.get(b) === signedAfter.readers.get(a) ? 0 : 1
    return [links, inputs.length - links + (Predicate.isUndefined(title) ? 0 : 1), readers]
  }

  // 3. The rest, by class, the nodes they read from first.
  const afterByClass = Array.groupBy(Record.toEntries(after), ([, node]) => node.class_type)
  for (const [b, node] of beforeSide.sorted) {
    const candidates = Array.filter(
      Option.getOrElse(Record.get(afterByClass, node.class_type), () => []),
      ([a]) => !taken.has(a)
    )
    if (!pairs.has(b) && Array.isReadonlyArrayNonEmpty(candidates)) {
      const scored = Array.map(candidates, ([a, other]) => [a, distance(b, node, a, other)] as const)
      // `Array.min` keeps the first of equals: the earliest in `after`.
      pair(b, Array.min(scored, closest)[0])
    }
  }

  const paired = Array.getSomes(
    Array.map(Record.keys(before), (b) =>
      Option.map(Option.fromUndefinedOr(pairs.get(b)), (a) => ({ before: b, after: a }))
    )
  )
  return {
    paired,
    changed: Array.filterMap(paired, ({ before: b, after: a }) => {
      const nodes = Option.all([Record.get(before, b), Record.get(after, a)])
      if (same(b, a) || Option.isNone(nodes)) {
        return Result.failVoid
      }
      const [wasNode, nowNode] = nodes.value
      const changes = changesOf(wasNode, nowNode)
      return Predicate.isUndefined(changes.title) && !Array.isReadonlyArrayNonEmpty(changes.inputs)
        ? Result.failVoid
        : Result.succeed<NodeChange>({ before: b, after: a, classType: wasNode.class_type, ...changes })
    }),
    added: Array.filter(Record.keys(after), (a) => !taken.has(a)),
    removed: Array.filter(Record.keys(before), (b) => !pairs.has(b))
  }
}

/** From the API format to the editor's. */
import { Array, Effect, Equal, Graph, HashSet, Option, Order, Predicate, Record, Result, String } from "effect"
import type { ApiNode } from "../../ApiWorkflow.ts"
import * as ApiGraph from "../../../internal/apiGraph.ts"
import * as NodeSpec from "../../NodeSpec.ts"
import { restoredValue } from "../restoredValue.ts"
import { drawnIn, filled, hasNoSocket, Sends } from "./drawnWidgets.ts"
import { orProblems } from "./flatGraph.ts"
import { type EditorWorkflow, type InputSlot, type Link, type Node, type NodeId } from "./model.ts"
import { decodeCountedId, freeAfter, type Taken } from "./opening.ts"
import { ConversionFailed, Problem } from "./problems.ts"
import { holdingFor, queued, unwrapCurve, unwrapList, wrapList } from "./queuedValues.ts"
import { type VirtualNode, VirtualNodes } from "./virtualNodes.ts"
import { type Placed, Saved, valueAt, widgetLayout, widgetsOf } from "./widgetLayout.ts"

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
              return heldFor(input, restoredValue(input, value.value))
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
        Array.isArray(unwrapList(value))
          ? "it is a socket in the editor, which takes a link, not a list; link it to a node that outputs the list"
          : "it is a socket in the editor, which takes a link, not a value; link it to a node that outputs the value, such as PrimitiveInt"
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
    const title = meta?.title ?? undefined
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

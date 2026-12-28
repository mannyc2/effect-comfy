/** A workflow and all its subgraphs as one graph, which links are followed in. */
import { Array, Data, Graph, Option, Predicate, Record, Result, String } from "effect"
import { type EditorWorkflow, type InputSlot, type Node } from "./model.ts"
import { type Reading } from "./nodeWidgets.ts"
import { isUnder, widgetOf } from "./opening.ts"
import { WorkflowProblem } from "../../WorkflowProblem.ts"
import { BYPASSED, linksById, MUTED, type SavedLink, SUBGRAPH_INPUT, SUBGRAPH_OUTPUT, typeName } from "./savedGraph.ts"
import { innermostFirst, type Opening, openInputs } from "./subgraphInputs.ts"
import { restoredByName } from "./virtualNodes.ts"

// One graph of a normalized workflow, its own or a subgraph's.
interface Loaded {
  readonly nodes: ReadonlyArray<Node>
  readonly links: ReadonlyMap<number, SavedLink>
}

export interface Definition extends Loaded, Opening {
  // The widget that each of its inputs shows, with what the nodes in it save.
  readonly promoted: ReadonlyArray<Option.Option<Promoted>>
}

// The root graph and the subgraph definitions, by id.
interface Opened {
  readonly root: Loaded
  readonly definitions: ReadonlyMap<string, Definition>
}

// The nodes of one graph (the root, or one subgraph instance's definition),
// for the editor-only handlers, which look up their siblings by id, and those
// of the graph that has the instance.
export interface Siblings {
  readonly nodes: ReadonlyArray<Node>
  readonly vertices: ReadonlyMap<string, Graph.NodeIndex>
  readonly around: Option.Option<Siblings>
}

/**
 * A vertex of the flattened workflow, its edges being the saved links.
 *
 * - `Node`: an editor node at execution id `id`; an edge into it ends at
 *   the index of the input in `node.inputs`, as the editor numbers slots.
 * - `SubgraphInputs`: a subgraph instance's inputs side. Edges into it end at
 *   the instance's input index, like a node's. The first are the subgraph's
 *   inputs (`normalize`), and then come those that the instance has of its own
 *   (`Owned`). One that is not linked reads the instance's widget for it,
 *   `promoted[k]`. `types[k]` is its type.
 * - `SubgraphOutputs`: the instance's outputs side, whose output `k` passes
 *   on what the definition links to its output `k`.
 */
export type Vertex = Data.TaggedEnum<{
  Node: {
    readonly id: string
    readonly node: Node
    readonly siblings: Siblings
  }
  SubgraphInputs: {
    readonly promoted: ReadonlyArray<Option.Option<Promoted>>
    readonly types: ReadonlyArray<string>
  }
  SubgraphOutputs: {}
}>

// A value that is sent, and where it is saved: the node that holds it, and the
// name of its widget there.
export interface Held {
  readonly node: string
  readonly widget: string
  readonly value: unknown
}

/**
 * The widget a subgraph instance shows for one of its inputs, which the
 * editor promotes from the first inner widget the input feeds: a node's, or
 * the one a nested instance shows for its own input, and so on down to a
 * node's widget (`from`, the widget `widget` of `node`). Every inner input the
 * subgraph input feeds reads its value, the widgets' and the sockets' alike:
 * the value the instance saved for it, or else the one the nested instance
 * saved, or else the inner widget's (`saved` is the first that was saved).
 */
export interface Promoted {
  readonly saved: Option.Option<Held>
  readonly from: { readonly node: Node; readonly widget: string }
}

// What the node of a subgraph shows for its input `slot`. The value that it
// holds itself comes before one from further in. The widgets of what it has
// beside the subgraph's inputs are its own.
export const shownAt = ({ promoted }: Definition, node: Node, slot: number): Option.Option<Promoted> =>
  Option.flatMap(Array.get(node.inputs ?? [], slot), (input) => {
    const ownValue = Option.map(Record.get(node.widgets_values_named ?? {}, input.name), (value): Held => ({
      node: `${node.id}`,
      widget: input.name,
      value
    }))
    return Option.match(Array.get(promoted, slot), {
      onNone: () => Option.map(widgetOf(input), (widget) => ({ from: { node, widget }, saved: ownValue })),
      onSome: (shown) => Option.map(shown, ({ from, saved }) => ({ from, saved: Option.orElse(ownValue, () => saved) }))
    })
  })

// The widget behind each input of a subgraph, which is further in than the one
// it shows when that is a nested subgraph's node's. `definitions` are those of
// the subgraphs in it: one that is in itself is none of them, and shows none.
const promotions = (
  definitions: ReadonlyMap<string, Definition>,
  subgraphs: ReadonlySet<string>,
  { inputs, subgraph: { nodes } }: Opening
): ReadonlyArray<Option.Option<Promoted>> => {
  const byId = new Map(Array.map(nodes, (node) => [`${node.id}`, node] as const))
  return Array.map(inputs, ({ shows }) =>
    Option.flatMap(shows, ({ node: id, slot, widget }) =>
      Option.flatMap(Option.fromUndefinedOr(byId.get(id)), (node) => {
        const nested = definitions.get(node.type)
        if (nested !== undefined) {
          return shownAt(nested, node, slot)
        }
        return subgraphs.has(node.type) ? Option.none() : Option.some({ from: { node, widget }, saved: Option.none() })
      })
    )
  )
}

export const load = ({ definitions, links, nodes }: EditorWorkflow, reading: Reading): Opened => {
  const subgraphs = definitions?.subgraphs ?? []
  const ids = new Set(Array.map(subgraphs, ({ id }) => id))
  const loaded = new Map<string, Definition>()
  for (const subgraph of innermostFirst(subgraphs)) {
    const opening = { subgraph, inputs: openInputs(reading, loaded, subgraph) }
    loaded.set(subgraph.id, {
      ...opening,
      nodes: subgraph.nodes,
      links: linksById(subgraph.links),
      promoted: promotions(loaded, ids, opening)
    })
  }
  return { root: { nodes, links: linksById(links) }, definitions: loaded }
}

export const Vertex = Data.taggedEnum<Vertex>()

export interface Wire {
  readonly originSlot: number
  readonly targetSlot: number
}

export type Flat = Graph.DirectedGraph<Vertex, Wire>

// An input that a subgraph instance has of its own, which goes with one of the
// subgraph's (`engine.seed` with `engine`). In the prompt, each node that the
// subgraph's input feeds has it too, under the name of its own input
// (`ExecutableNodeDTO._ownedInputs`).
interface Owned {
  readonly input: InputSlot
  // Its place on the instance's inputs side.
  readonly slot: number
  // What its name has after that of the subgraph's input (`.seed`).
  readonly rest: string
}

// A subgraph instance's inputs and outputs sides.
interface Boundary {
  readonly inputs: Graph.NodeIndex
  readonly outputs: Graph.NodeIndex
  // What it has of its own, by the subgraph's input that it goes with.
  readonly owned: ReadonlyMap<number, ReadonlyArray<Owned>>
}

const ownedOn = ({ subgraph }: Definition, { inputs = [] }: Node): Boundary["owned"] => {
  const shared = subgraph.inputs ?? []
  const own = Array.drop(
    Array.map(inputs, (input, slot) => ({ input, slot })),
    shared.length
  )
  return new Map(
    Array.isReadonlyArrayNonEmpty(own)
      ? Array.map(shared, ({ name }, at) => [
          at,
          Array.map(
            Array.filter(own, ({ input }) => isUnder(input.name, name)),
            (each) => ({ ...each, rest: String.slice(each.input.name, name.length) })
          )
        ])
      : []
  )
}

// One graph to add: the root, or a subgraph instance's definition at `path`.
interface Scope extends Loaded {
  readonly path: ReadonlyArray<string>
  // The instance's sides; none for the root.
  readonly boundary: Boundary | undefined
  // The definitions this scope is inside, outermost first.
  readonly within: ReadonlyArray<string>
  readonly around: Option.Option<Siblings>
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
  definitions: ReadonlyMap<string, Definition>,
  { around, boundary, links, nodes, path, within }: Scope,
  restoreNamed: boolean
): ReadonlyArray<WorkflowProblem> => {
  // Where an edge from a node of this graph starts, and where one into it
  // ends. A muted or bypassed instance nested in a subgraph also passes
  // its inputs to the nodes inside it, in `alsoInto`.
  const sources = new Map<string, Graph.NodeIndex>()
  const targets = new Map<string, Graph.NodeIndex>()
  const alsoInto = new Map<string, Graph.NodeIndex>()
  const siblings: Siblings = {
    nodes: restoreNamed ? Array.map(nodes, (node) => restoredByName(node)) : nodes,
    vertices: targets,
    around
  }
  const problems: Array<WorkflowProblem> = []
  // The nodes with all their inputs, of which the last come from these places on
  // the inputs side around them.
  const placed: Array<{ readonly node: Node; readonly from: ReadonlyArray<number> }> = []
  if (boundary !== undefined) {
    sources.set(SUBGRAPH_INPUT, boundary.inputs)
  }
  for (const saved of nodes) {
    const id = `${saved.id}`
    const at = [...path, id]
    const off = saved.mode === MUTED || saved.mode === BYPASSED
    const definition = definitions.get(saved.type)
    const given = Array.flatMap(saved.inputs ?? [], ({ link, name }) => {
      const from = Predicate.isNotNullish(link) ? links.get(link) : undefined
      return from?.origin === SUBGRAPH_INPUT
        ? Array.map(boundary?.owned.get(from.originSlot) ?? [], ({ input, rest, slot }) => ({
            input: { ...input, name: `${name}${rest}`, link: null },
            slot
          }))
        : []
    })
    const node = Array.isReadonlyArrayNonEmpty(given)
      ? { ...saved, inputs: [...(saved.inputs ?? []), ...Array.map(given, ({ input }) => input)] }
      : saved
    placed.push({ node, from: Array.map(given, ({ slot }) => slot) })
    if (definition !== undefined && Array.contains(within, definition.subgraph.id)) {
      problems.push(
        WorkflowProblem.cases.Malformed.make({
          message: `Subgraph ${definition.subgraph.name ?? definition.subgraph.id} contains itself (node ${Array.join(at, ":")}). Take it out of itself in ComfyUI, and save the workflow again.`
        })
      )
    } else if (definition !== undefined && (boundary !== undefined || !off)) {
      const inside = [...within, definition.subgraph.id]
      const inner: Boundary = {
        inputs: Graph.addNode(
          graph,
          Vertex.SubgraphInputs({
            // An input that is linked reads the link.
            promoted: Array.map(node.inputs ?? [], ({ link }, slot) =>
              Predicate.isNotNullish(link) ? Option.none() : shownAt(definition, node, slot)
            ),
            types: Array.map(node.inputs ?? [], ({ type }) => typeName(type))
          })
        ),
        outputs: Graph.addNode(graph, Vertex.SubgraphOutputs()),
        owned: ownedOn(definition, node)
      }
      problems.push(
        ...addScope(
          graph,
          definitions,
          {
            nodes: definition.nodes,
            links: definition.links,
            path: at,
            boundary: inner,
            within: inside,
            around: Option.some(siblings)
          },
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
  // A node's input follows the link it names. One that no input names, as editors
  // leave behind, is not followed, though ComfyUI 0.48's connects it. `normalize`
  // has put those that end at a subgraph's node in its inputs.
  for (const { from, node } of placed) {
    const { inputs = [] } = node
    const ends = Array.filter([targets.get(`${node.id}`), alsoInto.get(`${node.id}`)], (end) => end !== undefined)
    for (const target of ends) {
      for (const [targetSlot, input] of inputs.entries()) {
        const link = Predicate.isNotNullish(input.link) ? links.get(input.link) : undefined
        if (link !== undefined) {
          wire(link.origin, link.originSlot, target, targetSlot)
        }
      }
      for (const [index, originSlot] of from.entries()) {
        wire(SUBGRAPH_INPUT, originSlot, target, inputs.length - from.length + index)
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

export const orProblems = <A>(
  value: A,
  problems: ReadonlyArray<WorkflowProblem>
): Result.Result<A, Array.NonEmptyReadonlyArray<WorkflowProblem>> =>
  Array.isReadonlyArrayNonEmpty(problems) ? Result.fail(problems) : Result.succeed(value)

/**
 * Reads the root graph and, in place of each subgraph instance, its
 * definition's nodes, into one Effect `Graph`. A subgraph that contains
 * itself fails it.
 */
export const flatten = (
  { definitions, root }: Opened,
  restoreNamed: boolean
): Result.Result<Flat, Array.NonEmptyReadonlyArray<WorkflowProblem>> => {
  const graph = Graph.beginMutation(Graph.directed<Vertex, Wire>())
  const outermost: Scope = { ...root, path: [], boundary: undefined, within: [], around: Option.none() }
  const problems = addScope(graph, definitions, outermost, restoreNamed)
  return orProblems(Graph.endMutation(graph), problems)
}

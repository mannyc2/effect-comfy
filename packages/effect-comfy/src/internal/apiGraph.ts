/**
 * An API-format workflow as an Effect `Graph`: a node per workflow node,
 * holding its id, and an edge per link, from the node whose output is read to
 * the node whose input it feeds.
 *
 * ComfyUI reads every list among a node's inputs as a link, the id of a node
 * and the number of one of its outputs (a list value goes wrapped, as
 * `{"__value__": [...]}`). It rejects a workflow whose links are no such pair,
 * name a node it does not have, or feed nodes into each other in a loop, but
 * only once it is queued. Reading the links as a graph finds these before
 * anything is sent.
 */
import { Array, Equal, Graph, HashMap, Option, Order, Record, Result, Schema } from "effect"

/** A link: which output of the source node feeds which input of the target. */
export interface Wire {
  readonly slot: number
  readonly input: string
}

/** An input of node `nodeId`, whose class is `classType`. */
export interface Input {
  readonly nodeId: string
  readonly classType: string
  readonly input: string
}

/** An input that output `slot` of `source` feeds. */
export interface Link extends Input {
  readonly source: string
  readonly slot: number
}

/** The workflow's links, and the inputs that hold a list that is no link. */
export interface ApiGraph {
  readonly graph: Graph.DirectedGraph<string, Wire>
  readonly links: ReadonlyArray<Link>
  readonly malformed: ReadonlyArray<Input>
}

// ComfyUI reads the output as an index into the class's outputs, so a
// fraction fails there, and a negative number counts from the end, which no
// editor or export writes.
export const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))]))

/** A list that ComfyUI takes for a link: a text, then a number, which `true` is to Python. */
export const LinkLike = Schema.Tuple([Schema.String, Schema.Union([Schema.Finite, Schema.Boolean])])

export const readsAsLink = Schema.is(LinkLike)

/** Refuses a list that ComfyUI takes for a link, which no value can be (`asMisread`). */
export const isNoLink = Schema.makeFilter<unknown>((value) => !readsAsLink(value), {
  expected: "a list other than one text and one number, which ComfyUI reads as a link",
  // JSON Schema leaves the check out. Without this it would leave out a default or description given after it too.
  toJsonSchema: () => [{}, true]
})

const decodeMisread = Schema.decodeUnknownOption(Schema.Struct({ __value__: LinkLike }))

/**
 * The list in a `{ "__value__": [...] }`, when ComfyUI takes it for a link. It
 * unwraps a value while it checks a prompt and looks for links again when it
 * runs it, so there is no way to send this list: where the text is the id of a
 * node, that node's output takes its place without a word, and where it is not,
 * ComfyUI's worker ends, and every prompt fails until it is restarted (v0.48.0).
 *
 * It is no link either, not even one to a node that is there: ComfyUI does not
 * check that node, nor read what is wrapped in its inputs.
 */
export const asMisread = (value: unknown): Option.Option<typeof LinkLike.Type> =>
  Option.map(decodeMisread(value), ({ __value__: list }) => list)

/** What an input holds, when that is a link. */
export const asLink = (value: unknown): Option.Option<readonly [source: string, slot: number]> =>
  isLink(value) ? Option.some(value) : Option.none()

/** Reads the links of a workflow's nodes, given by id with their inputs. */
export const fromNodes = (
  nodes: Readonly<Record<string, { readonly class_type: string; readonly inputs: Readonly<Record<string, unknown>> }>>
): ApiGraph => {
  const lists = Array.flatMap(Record.toEntries(nodes), ([nodeId, { class_type: classType, inputs }]) =>
    Array.filterMap(Record.toEntries(inputs), ([input, value]) =>
      Array.isArray(value) ? Result.succeed({ at: { nodeId, classType, input }, value }) : Result.failVoid
    )
  )
  const [links, malformed] = Array.partition(lists, ({ at, value }): Result.Result<Link, Input> =>
    isLink(value) ? Result.succeed({ ...at, source: value[0], slot: value[1] }) : Result.fail(at)
  )
  const graph = Graph.directed<string, Wire>((mutable) => {
    const indexOf = Record.map(nodes, (_, node) => Graph.addNode(mutable, node))
    for (const link of links) {
      // `Record.get` reads own keys only, so a link to "toString" finds no node.
      const ends = Option.all([Record.get(indexOf, link.source), Record.get(indexOf, link.nodeId)])
      if (Option.isSome(ends)) {
        Graph.addEdge(mutable, ends.value[0], ends.value[1], { slot: link.slot, input: link.input })
      }
    }
  })
  return { graph, links, malformed }
}

/**
 * Each group of nodes that feed each other, by id, in id order: the strongly
 * connected components with more than one node, and nodes linked to
 * themselves.
 */
export const loops = (graph: Graph.DirectedGraph<string, Wire>): ReadonlyArray<Array.NonEmptyReadonlyArray<string>> =>
  Array.sort(
    Array.filterMap(Graph.stronglyConnectedComponents(graph), (component) => {
      const [first] = component
      const looped = component.length > 1 || (first !== undefined && Graph.hasEdge(graph, first, first))
      const ids = Array.sort(Array.getSomes(Array.map(component, (index) => Graph.getNode(graph, index))), Order.String)
      return looped && Array.isReadonlyArrayNonEmpty(ids) ? Result.succeed(ids) : Result.failVoid
    }),
    Order.mapInput(Order.String, (ids: Array.NonEmptyReadonlyArray<string>) => ids[0])
  )

/**
 * The workflow's node ids in an order where each comes after the nodes it
 * reads from, and the loop each is in: a number the nodes that feed each other
 * share, and that every other node has alone. Nodes in one loop have no such
 * order, so the links between them (and a node's link to itself) are the ones
 * a node may come before.
 */
export interface Sorted {
  readonly ids: ReadonlyArray<string>
  readonly loopOf: Readonly<Record<string, number>>
}

/** Sorts a workflow's nodes so that each comes after the nodes it reads from. */
export const sourcesFirst = (graph: Graph.DirectedGraph<string, Wire>): Sorted => {
  const components = Graph.stronglyConnectedComponents(graph)
  const componentOf = HashMap.fromIterable(
    Array.flatMap(components, (component, loop) => Array.map(component, (index) => [index, loop] as const))
  )
  const withinLoops = Array.filterMap(Graph.entries(Graph.edges(graph)), ([index, edge]) =>
    Equal.equals(HashMap.get(componentOf, edge.source), HashMap.get(componentOf, edge.target))
      ? Result.succeed(index)
      : Result.failVoid
  )
  // Without the links inside loops the graph has none, so `topo`, which
  // throws on a loop, cannot throw.
  const acyclic = Graph.mutate(graph, (mutable) => {
    Graph.removeEdges(mutable, withinLoops)
  })
  return {
    ids: Array.fromIterable(Graph.values(Graph.topo(acyclic))),
    loopOf: Record.fromEntries(
      Array.flatMap(components, (component, loop) =>
        Array.getSomes(
          Array.map(component, (index) => Option.map(Graph.getNode(graph, index), (id) => [id, loop] as const))
        )
      )
    )
  }
}

/**
 * The nodes `ends` read from, through any number of links, and `ends`
 * themselves: what ComfyUI checks and runs to give those nodes' results.
 */
export const upstream = (
  graph: Graph.DirectedGraph<string, Wire>,
  ends: ReadonlyArray<string>
): ReadonlyArray<string> =>
  Array.fromIterable(
    Graph.values(
      Graph.dfs(graph, {
        start: Graph.findNodes(graph, (node) => Array.contains(ends, node)),
        direction: "incoming"
      })
    )
  )

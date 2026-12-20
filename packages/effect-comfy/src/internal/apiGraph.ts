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
import { Array, Graph, Option, Order, Record, Result, Schema } from "effect"

/** A link: which output of the source node feeds which input of the target. */
export interface Wire {
  readonly slot: number
  readonly input: string
}

/** The input of `node` that output `slot` of `source` feeds. */
export interface Link {
  readonly node: string
  readonly input: string
  readonly source: string
  readonly slot: number
}

/** An input that holds a list that is no link. */
export interface Malformed {
  readonly node: string
  readonly input: string
}

/** A link whose source node is not in the workflow. */
export interface MissingSource {
  readonly node: string
  readonly input: string
  readonly source: string
}

/**
 * The workflow's links, the lists that are no link, and the links that name
 * a node it does not have.
 */
export interface ApiGraph {
  readonly graph: Graph.DirectedGraph<string, Wire>
  readonly links: ReadonlyArray<Link>
  readonly malformed: ReadonlyArray<Malformed>
  readonly missing: ReadonlyArray<MissingSource>
}

// ComfyUI reads the output as an index into the class's outputs, so a
// fraction fails there, and a negative number counts from the end, which no
// editor or export writes.
export const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))]))

/** Reads the links of a workflow's nodes, given by id with their inputs. */
export const fromNodes = (
  nodes: Readonly<Record<string, { readonly inputs: Readonly<Record<string, unknown>> }>>
): ApiGraph => {
  const lists = Array.flatMap(Record.toEntries(nodes), ([node, { inputs }]) =>
    Array.filterMap(Record.toEntries(inputs), ([input, value]) =>
      Array.isArray(value) ? Result.succeed({ node, input, value }) : Result.failVoid
    )
  )
  const [links, malformed] = Array.partition(lists, ({ input, node, value }): Result.Result<Link, Malformed> =>
    isLink(value) ? Result.succeed({ node, input, source: value[0], slot: value[1] }) : Result.fail({ node, input })
  )
  const graph = Graph.directed<string, Wire>((mutable) => {
    const indexOf = Record.map(nodes, (_, node) => Graph.addNode(mutable, node))
    for (const link of links) {
      // `Record.get` reads own keys only, so a link to "toString" finds no node.
      const ends = Option.all([Record.get(indexOf, link.source), Record.get(indexOf, link.node)])
      if (Option.isSome(ends)) {
        Graph.addEdge(mutable, ends.value[0], ends.value[1], { slot: link.slot, input: link.input })
      }
    }
  })
  return {
    graph,
    links,
    malformed,
    missing: Array.filterMap(links, ({ input, node, source }) =>
      Record.has(nodes, source) ? Result.failVoid : Result.succeed({ node, input, source })
    )
  }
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
      const ids = Array.sort(
        Array.filterMap(component, (index) => Result.fromOption(Graph.getNode(graph, index), () => undefined)),
        Order.String
      )
      return looped && Array.isReadonlyArrayNonEmpty(ids) ? Result.succeed(ids) : Result.failVoid
    }),
    Order.mapInput(Order.String, (ids: Array.NonEmptyReadonlyArray<string>) => ids[0])
  )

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

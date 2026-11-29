/**
 * An API-format workflow as an Effect `Graph`: a node per workflow node,
 * holding its id, and an edge per link, from the node whose output is read to
 * the node whose input it feeds.
 *
 * ComfyUI rejects a workflow whose links name a node it does not have, or
 * whose nodes feed each other in a loop, but only once it is queued. Reading
 * the links as a graph finds both before anything is sent.
 */
import { Array, Graph, Option, Order, Record, Result, Schema } from "effect"

/** A link: which output of the source node feeds which input of the target. */
export interface Wire {
  readonly slot: number
  readonly input: string
}

/** A link whose source node is not in the workflow. */
export interface MissingSource {
  readonly node: string
  readonly input: string
  readonly source: string
}

/** The workflow's links, and the ones that name a node it does not have. */
export interface ApiGraph {
  readonly graph: Graph.DirectedGraph<string, Wire>
  readonly missing: ReadonlyArray<MissingSource>
}

const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Finite]))

interface Link {
  readonly node: string
  readonly input: string
  readonly source: string
  readonly slot: number
}

const linksOf = (node: string, inputs: Readonly<Record<string, unknown>>): ReadonlyArray<Link> =>
  Array.filterMap(Record.toEntries(inputs), ([input, value]) =>
    isLink(value) ? Result.succeed({ node, input, source: value[0], slot: value[1] }) : Result.failVoid
  )

/** Reads the links of a workflow's nodes, given by id with their inputs. */
export const fromNodes = (
  nodes: Readonly<Record<string, { readonly inputs: Readonly<Record<string, unknown>> }>>
): ApiGraph => {
  const links = Array.flatMap(Record.toEntries(nodes), ([node, { inputs }]) => linksOf(node, inputs))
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

/** What the parts of a saved graph have in common: its links in either form, its modes, its types. */
import { Array, Option, pipe, Predicate, Schema, String } from "effect"
import { Definitions, type EditorWorkflow, type Link, type Subgraph, TupleLink } from "./model.ts"

// The ids LiteGraph gives a subgraph's input and output sides.
export const SUBGRAPH_INPUT = "-10"

export const SUBGRAPH_OUTPUT = "-20"

export const MUTED = 2

export const BYPASSED = 4

// The nodes and links of a workflow or of one of its subgraphs.
export type SavedGraph = Pick<Subgraph, "nodes" | "links">

export interface SavedLink {
  readonly origin: string
  readonly originSlot: number
  readonly target: string
  readonly targetSlot: number
}

export const isTupleLink = Schema.is(TupleLink)

export const savedLink = (link: Link): readonly [number, SavedLink] =>
  isTupleLink(link)
    ? [link[0], { origin: `${link[1]}`, originSlot: link[2], target: `${link[3]}`, targetSlot: link[4] }]
    : [
        link.id,
        {
          origin: `${link.origin_id}`,
          originSlot: link.origin_slot,
          target: `${link.target_id}`,
          targetSlot: link.target_slot
        }
      ]

// The first link of each id, as LiteGraph reads them.
export const linksById = (links: ReadonlyArray<Link> | undefined): ReadonlyMap<number, SavedLink> => {
  const byId = new Map<number, SavedLink>()
  for (const link of links ?? []) {
    const [id, saved] = savedLink(link)
    if (!byId.has(id)) {
      byId.set(id, saved)
    }
  }
  return byId
}

const decodeDefinitions = Schema.decodeUnknownOption(Definitions)

// Every subgraph definition, nested ones included. The editor writes them
// all at the root; nested lists are read too, for files from elsewhere.
export const subgraphsOf = (definitions: typeof Definitions.Type | undefined): ReadonlyArray<Subgraph> =>
  Array.flatMap(definitions?.subgraphs ?? [], (subgraph) =>
    Array.prepend(subgraphsOf(Option.getOrUndefined(decodeDefinitions(subgraph["definitions"]))), subgraph)
  )

/**
 * Every class a workflow uses, in its subgraphs too, without the subgraph
 * instances themselves: the classes whose `NodeSpec`s `toApi` needs.
 *
 * **Example** (Listing the classes of a workflow with a subgraph)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 *
 * EditorWorkflow.classTypes(editor) // => ["LoadImage", "SaveImage", "ImageScaleBy"]
 * ```
 *
 * @since 0.0.0
 * @category conversion
 */
export const classTypes = (editor: EditorWorkflow): ReadonlyArray<string> => {
  const subgraphs = subgraphsOf(editor.definitions)
  return pipe(
    Array.appendAll(
      editor.nodes,
      Array.flatMap(subgraphs, (subgraph) => subgraph.nodes)
    ),
    Array.map((node) => node.type),
    Array.difference(Array.map(subgraphs, (subgraph) => subgraph.id)),
    Array.dedupe
  )
}

export const typeName = (type: unknown): string => (Predicate.isString(type) ? type : "")

export const isAny = (type: string) => type === "*" || type === ""

// LiteGraph's check: `*` or no type fits anything, otherwise any shared
// member of the comma-separated lists, ignoring case.
export const fits = (a: string, b: string): boolean =>
  isAny(a) ||
  isAny(b) ||
  Array.some(String.split(String.toLowerCase(a), ","), (type) =>
    Array.contains(String.split(String.toLowerCase(b), ","), type)
  )

const groupNodePrefixes = ["workflow>", "workflow/"]

export const isGroupNodeType = (type: string) =>
  Array.some(groupNodePrefixes, (prefix) => String.startsWith(type, prefix))

// The types that a node made of this group node can have.
export const groupNodeTypes = (name: string): ReadonlyArray<string> =>
  Array.map(groupNodePrefixes, (prefix) => `${prefix}${name}`)

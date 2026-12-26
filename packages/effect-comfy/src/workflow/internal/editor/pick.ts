/** A part of a workflow as a workflow of its own. */
import { Array, HashSet, Option, Predicate, Record, Schema, Struct } from "effect"
import { itemsOf } from "../../../internal/itemsOf.ts"
import { type EditorWorkflow, type Node, Rest } from "./model.ts"
import { decodeKeyed, decodeList, settled } from "./opening.ts"
import { groupNodeTypes, savedLink } from "./savedGraph.ts"

/**
 * Some of a workflow's nodes, by the id each has in the editor (`normalize`),
 * and of its groups, by their place in its list of groups.
 *
 * @since 0.0.5
 * @category models
 */
export interface Part {
  readonly nodes: ReadonlyArray<string>
  readonly groups: ReadonlyArray<number>
}

const decodeReroute = Schema.decodeUnknownOption(
  Schema.StructWithRest(Schema.Struct({ linkIds: Schema.Array(Schema.Finite) }), Rest)
)

const decodeLinkExtension = Schema.decodeUnknownOption(
  Schema.StructWithRest(Schema.Struct({ id: Schema.Finite }), Rest)
)

const decodeGroupNode = Schema.decodeUnknownOption(
  Schema.Struct({ nodes: Schema.Array(Schema.Struct({ type: Schema.String })) })
)

// The subgraphs and the legacy group nodes that these nodes of a settled
// workflow are made of, all the way down. Of what a subgraph has under `extra`
// only that comes along which says how it looks: an extension can keep anything there.
const looks = ["workflowRendererVersion", "reroutes", "linkExtensions", "linkPresentation"]

const madeOf = (editor: EditorWorkflow, nodes: ReadonlyArray<Node>) => {
  const definitions = editor.definitions?.subgraphs ?? []
  const groupNodes = Option.getOrElse(decodeKeyed(editor.extra?.["groupNodes"]), () => ({}))
  const inner = new Map<string, ReadonlyArray<{ readonly type: string }>>([
    ...Array.map(definitions, ({ id, nodes: own }) => [id, own] as const),
    ...Array.flatMap(Record.toEntries(groupNodes), ([name, group]) => {
      const own = Option.match(decodeGroupNode(group), { onNone: () => [], onSome: (each) => each.nodes })
      return Array.map(groupNodeTypes(name), (type) => [type, own] as const)
    })
  ])
  const types = new Set(Array.map(nodes, ({ type }) => type))
  // It goes on to those that are added on the way.
  for (const type of types) {
    for (const each of inner.get(type) ?? []) {
      types.add(each.type)
    }
  }
  return {
    subgraphs: Array.map(
      Array.filter(definitions, ({ id }) => types.has(id)),
      (subgraph) => ({
        ...subgraph,
        ...Record.getSomes({
          extra: Option.map(decodeKeyed(subgraph["extra"]), (extra) =>
            Record.filter(extra, (_, key) => Array.contains(looks, key))
          )
        })
      })
    ),
    groupNodes: Record.filter(groupNodes, (_, name) => Array.some(groupNodeTypes(name), (type) => types.has(type)))
  }
}

/**
 * Part of a workflow as one of its own: what copying these nodes and groups in
 * the editor and pasting them into a new workflow gives, but for the ids, which
 * stay. It has the links between the nodes, with the reroute dots on them, and
 * the subgraphs that the nodes use. An input whose link is cut is no longer
 * linked, and its widget has the value it was saved with.
 *
 * Nothing else is taken over, so to share the part gives nothing else of the
 * workflow away: not the name of a group that was left out, say, or the prompt
 * of a run that an extension keeps under `extra`.
 *
 * **Example** (Taking two nodes out of a workflow)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const part = EditorWorkflow.pick(editor, { nodes: ["4", "3"], groups: [] })
 *
 * Array.map(part.nodes, ({ type }) => type) // => ["KSampler", "CheckpointLoaderSimple"]
 * part.links // => [[1, 4, 0, 3, 0, "MODEL"]]
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const pick = (saved: EditorWorkflow, part: Part): EditorWorkflow => {
  const editor = settled(saved)
  const ids = HashSet.fromIterable(part.nodes)
  const nodes = Array.filter(editor.nodes, (node) => HashSet.has(ids, `${node.id}`))
  const links = Array.filter(editor.links ?? [], (link) => {
    const [, { origin, target }] = savedLink(link)
    return HashSet.has(ids, origin) && HashSet.has(ids, target)
  })
  const linkIds = HashSet.fromIterable(Array.map(links, (link) => savedLink(link)[0]))
  const isKept = (link: number): boolean => HashSet.has(linkIds, link)
  const { groupNodes, subgraphs: used } = madeOf(editor, nodes)
  // Version 0.4 keeps the reroute dots under `extra`, version 1 at the root.
  const reroutes = (all: unknown) =>
    Option.map(Option.fromNullishOr(all), (list) =>
      Array.filter(
        Array.map(
          itemsOf(list, (item) => decodeReroute(item)),
          ({ floating: _, ...dot }) => ({ ...dot, linkIds: Array.filter(dot.linkIds, (link) => isKept(link)) })
        ),
        (dot) => Array.isReadonlyArrayNonEmpty(dot.linkIds)
      )
    )
  const extra = editor.extra ?? {}
  return {
    ...Struct.pick(editor, ["version", "last_node_id", "last_link_id", "state"]),
    nodes: Array.map(nodes, (node) => ({
      ...node,
      ...(node.inputs === undefined
        ? {}
        : {
            inputs: Array.map(node.inputs, (input) =>
              Predicate.isNullish(input.link) || isKept(input.link) ? input : { ...input, link: null }
            )
          }),
      ...(node.outputs === undefined
        ? {}
        : {
            outputs: Array.map(node.outputs, (output) =>
              Predicate.isNullish(output.links)
                ? output
                : { ...output, links: Array.filter(output.links, (link) => isKept(link)) }
            )
          })
    })),
    links,
    groups: Array.filter(
      Option.getOrElse(decodeList(editor["groups"]), () => []),
      (_, index) => Array.contains(part.groups, index)
    ),
    ...Record.getSomes({ reroutes: reroutes(editor["reroutes"]) }),
    definitions: { subgraphs: used },
    extra: Record.getSomes({
      frontendVersion: Record.get(extra, "frontendVersion"),
      workflowRendererVersion: Record.get(extra, "workflowRendererVersion"),
      reroutes: reroutes(extra["reroutes"]),
      linkExtensions: Option.map(Option.fromNullishOr(extra["linkExtensions"]), (list) =>
        Array.filter(
          itemsOf(list, (item) => decodeLinkExtension(item)),
          ({ id }) => isKept(id)
        )
      ),
      linkPresentation: Option.map(decodeKeyed(extra["linkPresentation"]), (all) =>
        Record.filter(all, (_, id) => isKept(Number(id)))
      ),
      groupNodes: Option.liftPredicate(groupNodes, (all) => !Record.isEmptyReadonlyRecord(all))
    })
  }
}

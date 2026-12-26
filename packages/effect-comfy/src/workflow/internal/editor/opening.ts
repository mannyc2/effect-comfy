/** The ids and links that a workflow has once the editor has opened it. */
import { Array, HashSet, Option, Predicate, Record, Result, Schema, String } from "effect"
import {
  type EditorWorkflow,
  type InputSlot,
  type Link,
  type Node,
  NodeId,
  Rest,
  type Subgraph,
  type SubgraphSlot
} from "./model.ts"
import { isTupleLink, type SavedGraph, savedLink, SUBGRAPH_INPUT, SUBGRAPH_OUTPUT, subgraphsOf } from "./savedGraph.ts"

// The node ids taken so far while the editor opens a workflow, and the last
// one it counted.
export interface Taken {
  readonly ids: HashSet.HashSet<string>
  readonly last: number
}

// An id LiteGraph counts toward the last one it gave out (`observeNodeId`):
// a whole number from 0 up.
const Counted = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

// A saved id that LiteGraph counts, written plainly ("12", not "12.0" or "012").
export const decodeCountedId = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9][0-9]*)$/)).pipe(
    Schema.decodeTo(Schema.FiniteFromString),
    Schema.decodeTo(Counted)
  )
)

// LiteGraph's `mintSequentialId`: the first id after the last one that is free.
export const freeAfter = ({ ids, last }: Taken): number => {
  const next = last + 1
  let id = Number.isSafeInteger(next) && next > 0 ? next : 1
  while (HashSet.has(ids, `${id}`)) {
    id = id === Number.MAX_SAFE_INTEGER ? 1 : id + 1
  }
  return id
}

// One node, as the editor reads it: it keeps its id when that is free, or else
// gets a new one.
const take = (taken: Taken, node: Node): readonly [Taken, Node] => {
  const saved = `${node.id}`
  if (HashSet.has(taken.ids, saved)) {
    const id = freeAfter(taken)
    return [
      { ids: HashSet.add(taken.ids, `${id}`), last: id },
      { ...node, id }
    ]
  }
  const last = Option.match(decodeCountedId(saved), {
    onNone: () => taken.last,
    onSome: (id) => Math.max(taken.last, id)
  })
  return [{ ids: HashSet.add(taken.ids, saved), last }, node]
}

const withEnds = (link: Link, idOf: (was: NodeId) => NodeId): Link =>
  isTupleLink(link)
    ? [link[0], idOf(link[1]), link[2], idOf(link[3]), link[4], ...Array.drop(link, 5)]
    : { ...link, origin_id: idOf(link.origin_id), target_id: idOf(link.target_id) }

export const withOriginSlot = (link: Link, slot: number): Link =>
  isTupleLink(link)
    ? [link[0], link[1], slot, link[3], link[4], ...Array.drop(link, 5)]
    : { ...link, origin_slot: slot }

export const withTargetSlot = (link: Link, slot: number): Link =>
  isTupleLink(link)
    ? [link[0], link[1], link[2], link[3], slot, ...Array.drop(link, 5)]
    : { ...link, target_slot: slot }

// The input or the output of a node that a link is at.
const socketAt = (node: NodeId, slot: number): string => `${slot}:${node}`

// A link as a node names it.
export const linkInto = (node: NodeId, link: number): string => `${link}:${node}`

// The nodes and links of a graph, agreeing on what is linked. The list of links
// decides. A link ends at the input of its target that names it (the one whose
// place it has, when several do), and an input that names any other is not
// linked. Of links into one input or into one output of a subgraph, whether by
// the slot they are saved with or by the one they get, the one that an input
// names is left, or else the first.
//
// One that no input names ends at the input its slot counts to in the node as
// the editor builds it. The inputs of a node that `isBuilt` are those, so it is
// linked there. In any other it is only left in the list.
export const joined = (nodes: ReadonlyArray<Node>, saved: ReadonlyArray<Link>, isBuilt: (node: Node) => boolean) => {
  const inputsNaming = Array.groupBy(
    Array.flatMap(nodes, ({ id, inputs = [] }) =>
      Array.filterMap(inputs, ({ link }, slot) =>
        Predicate.isNotNullish(link) ? Result.succeed({ slot, by: linkInto(id, link) }) : Result.failVoid
      )
    ),
    ({ by }) => by
  )
  const placed = Array.map(saved, (link) => {
    const [id, { origin, originSlot, target, targetSlot }] = savedLink(link)
    const naming = Array.map(
      Option.getOrElse(Record.get(inputsNaming, linkInto(target, id)), () => []),
      ({ slot }) => slot
    )
    const slot = Array.contains(naming, targetSlot) ? targetSlot : (naming[0] ?? targetSlot)
    return {
      id,
      link: withTargetSlot(link, slot),
      isNamed: Array.isReadonlyArrayNonEmpty(naming),
      from: socketAt(origin, originSlot),
      savedInto: socketAt(target, targetSlot),
      into: socketAt(target, slot)
    }
  })
  const [named, unnamed] = Array.partition(placed, (each) => (each.isNamed ? Result.succeed(each) : Result.fail(each)))
  // The last entry for a socket counts.
  const claimed = new Map(
    Array.map(Array.reverse([...named, ...unnamed]), ({ id, savedInto }) => [savedInto, id] as const)
  )
  const claiming = Array.filter(unnamed, ({ id, savedInto }) => claimed.get(savedInto) === id)
  const at = new Map(Array.map(Array.reverse([...named, ...claiming]), ({ id, into }) => [into, id] as const))
  const left = Array.filter(placed, ({ id, into }) => at.get(into) === id)
  const starting = Array.groupBy(left, ({ from }) => from)
  return {
    nodes: Array.map(nodes, (node): Node => ({
      ...node,
      ...(node.inputs === undefined
        ? {}
        : {
            inputs: Array.map(node.inputs, (input, slot) => {
              const link = at.get(socketAt(node.id, slot))
              return link === input.link ? input : { ...input, link: isBuilt(node) ? (link ?? null) : null }
            })
          }),
      ...(node.outputs === undefined
        ? {}
        : {
            outputs: Array.map(node.outputs, (output, slot) => ({
              ...output,
              links: Array.map(
                Option.getOrElse(Record.get(starting, socketAt(node.id, slot)), () => []),
                ({ id }) => id
              )
            }))
          })
    })),
    links: Array.map(left, ({ link }) => link)
  }
}

// Whether an input comes with another, as those of an option do with a DynamicCombo (`format.codec`).
export const isUnder = (name: string, input: string): boolean => String.startsWith(name, `${input}.`)

// The inputs that the editor builds a subgraph's node with, one for each of the
// subgraph's: as the node saved it, by its name, or else a new one. Then those
// that the node saved under one of these.
export const socketsFor = (
  inputs: ReadonlyArray<SubgraphSlot>,
  saved: ReadonlyArray<InputSlot>
): ReadonlyArray<InputSlot> => {
  const left = new Map<string, Array<InputSlot>>()
  for (const input of saved) {
    left.set(input.name, [...(left.get(input.name) ?? []), input])
  }
  const names = new Set(Array.map(inputs, ({ name }) => name))
  return [
    ...Array.map(
      inputs,
      ({ label, name, type }): InputSlot =>
        left.get(name)?.shift() ?? {
          name,
          type,
          ...Record.getSomes({ label: Option.fromUndefinedOr(label) }),
          link: null
        }
    ),
    ...Array.filter(saved, ({ name }) => !names.has(name) && Array.some(inputs, (input) => isUnder(name, input.name)))
  ]
}

const decodeWidgetName = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.NonEmptyString }))

// The name of the widget that an input saves under `widget`, by which the
// editor finds it.
export const widgetOf = (input: InputSlot): Option.Option<string> =>
  Option.map(decodeWidgetName(input.widget), ({ name }) => name)

const decodeLinkIds = Schema.decodeUnknownOption(Schema.Array(Schema.Finite))

// A subgraph with these nodes and links. Its inputs and outputs name the links
// they have (`linkIds`), and the links of an input are in the order it names
// them, whatever that of the list: it shows the widget of the first.
export const linkedTo = (
  subgraph: Subgraph,
  { links, nodes }: { readonly nodes: ReadonlyArray<Node>; readonly links: ReadonlyArray<Link> }
): Subgraph => {
  const byId = new Map(Array.map(links, (link) => [savedLink(link)[0], link] as const))
  const from = Array.groupBy(links, (link) => {
    const [, { origin, originSlot, target, targetSlot }] = savedLink(link)
    return origin === SUBGRAPH_INPUT ? socketAt(origin, originSlot) : socketAt(target, targetSlot)
  })
  const idsAt = (side: string, slot: number, own: unknown) => {
    const listed = Array.map(
      Option.getOrElse(Record.get(from, socketAt(side, slot)), () => []),
      (link) => savedLink(link)[0]
    )
    const there = new Set(listed)
    const named = Array.filter(
      Option.getOrElse(decodeLinkIds(own), () => []),
      (id) => there.has(id)
    )
    return { listed, linkIds: Array.fromIterable(new Set([...named, ...listed])) }
  }
  const inputs = Array.map(subgraph.inputs ?? [], (input, slot) => ({
    input,
    ...idsAt(SUBGRAPH_INPUT, slot, input["linkIds"])
  }))
  // Which link comes in the place of each.
  const moved = new Map(Array.flatMap(inputs, ({ linkIds, listed }) => Array.zip(listed, linkIds)))
  return {
    ...subgraph,
    nodes,
    links: Array.map(links, (link) => byId.get(moved.get(savedLink(link)[0]) ?? NaN) ?? link),
    ...(subgraph.inputs === undefined
      ? {}
      : { inputs: Array.map(inputs, ({ input, linkIds }) => ({ ...input, linkIds })) }),
    ...(subgraph.outputs === undefined
      ? {}
      : {
          outputs: Array.map(subgraph.outputs, (output, slot) => ({
            ...output,
            linkIds: idsAt(SUBGRAPH_OUTPUT, slot, output["linkIds"]).linkIds
          }))
        })
  }
}

// One graph as the editor opens it after those that have the ids `taken`, and
// the id that each of its nodes has now. A node that gets a new one keeps its
// links, unless it shared its own with another node: a link that names a shared
// id is one of the node that has it in the end. `subgraphs` are all of the
// workflow's, by id.
const openGraph = (taken: Taken, subgraphs: ReadonlyMap<string, Subgraph>, saved: SavedGraph) => {
  const [after, nodes] = Array.mapAccum(saved.nodes, taken, (before, node) => take(before, node))
  const ids = new Map<string, Option.Option<NodeId>>()
  for (const [{ id: was }, { id }] of Array.zip(saved.nodes, nodes)) {
    ids.set(`${was}`, ids.has(`${was}`) ? Option.none() : Option.some(id))
  }
  const idOf = (was: NodeId): NodeId =>
    Option.getOrElse(Option.flatten(Option.fromUndefinedOr(ids.get(`${was}`))), () => was)
  const links = firstOfEach(saved.links ?? [], (link) => `${savedLink(link)[0]}`)
  return {
    taken: after,
    idOf,
    ...joined(
      Array.map(nodes, (node): Node => {
        const subgraph = subgraphs.get(node.type)
        return subgraph === undefined ? node : { ...node, inputs: socketsFor(subgraph.inputs ?? [], node.inputs ?? []) }
      }),
      Array.map(links, (link) => withEnds(link, (was) => idOf(was))),
      ({ type }) => subgraphs.has(type)
    )
  }
}

const decodeFinite = Schema.decodeUnknownOption(Schema.Finite)

const decodeState = Schema.decodeUnknownOption(Schema.Struct({ lastNodeId: Counted }))

// Where the editor's count of node ids starts: `last_node_id` when the file
// has one, else a version 1 file's `state.lastNodeId`.
const lastNodeId = (editor: EditorWorkflow): number =>
  Predicate.hasProperty(editor, "last_node_id")
    ? Option.getOrElse(decodeFinite(editor["last_node_id"]), () => 0)
    : editor.version === 0.4
      ? 0
      : Option.match(decodeState(editor["state"]), { onNone: () => 0, onSome: (state) => state.lastNodeId })

// The first of the items that share a key, in order: `Array.dedupeWith`
// compares each item with every one kept, too slow for a subgraph of
// thousands of nodes.
const firstOfEach = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<A> => {
  const first = new Map<string, A>()
  for (const item of items) {
    const each = key(item)
    if (!first.has(each)) {
      first.set(each, item)
    }
  }
  return Array.fromIterable(first.values())
}

const idsOf = (nodes: ReadonlyArray<Node>): HashSet.HashSet<string> =>
  HashSet.fromIterable(Array.map(nodes, ({ id }) => `${id}`))

export const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))

export const decodeKeyed = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const decodeProxy = Schema.decodeUnknownOption(Schema.TupleWithRest(Schema.Tuple([NodeId]), [Schema.Unknown]))

const decodeExposure = Schema.decodeUnknownOption(Schema.StructWithRest(Schema.Struct({ sourceNodeId: NodeId }), Rest))

// A subgraph's node with the new ids of the nodes in it that its properties
// name: those whose widgets an older editor showed on it (`proxyWidgets`), and
// those whose pictures it shows.
const naming = (node: Node, idOf: (was: NodeId) => NodeId): Node => {
  const renumbered = (was: NodeId) => {
    const now = idOf(was)
    return `${now}` === `${was}` ? Result.failVoid : Result.succeed(`${now}`)
  }
  return Option.match(decodeKeyed(node["properties"]), {
    onNone: () => node,
    onSome: (properties) => {
      const renamedIn = (name: string, rename: (entry: unknown) => Option.Option<unknown>) =>
        Option.map(
          Option.flatMap(Record.get(properties, name), (saved) => decodeList(saved)),
          (entries) => Array.map(entries, (entry) => Option.getOrElse(rename(entry), () => entry))
        )
      return {
        ...node,
        properties: {
          ...properties,
          ...Record.getSomes({
            proxyWidgets: renamedIn("proxyWidgets", (entry) =>
              Option.filterMap(decodeProxy(entry), ([id, ...rest]) =>
                Result.map(renumbered(id), (now) => [now, ...rest])
              )
            ),
            previewExposures: renamedIn("previewExposures", (entry) =>
              Option.filterMap(decodeExposure(entry), (each) =>
                Result.map(renumbered(each.sourceNodeId), (now) => ({ ...each, sourceNodeId: now }))
              )
            )
          })
        }
      }
    }
  })
}

// The workflow with the ids and links that its nodes have once the editor has
// opened it, and all its subgraphs in one list. All else is as the file has it.
export const settled = (editor: EditorWorkflow): EditorWorkflow => {
  const definitions = firstOfEach(subgraphsOf(editor.definitions), (subgraph) => subgraph.id)
  const byId = new Map(Array.map(definitions, (subgraph) => [subgraph.id, subgraph] as const))
  const [{ last }, opened] = Array.mapAccum(
    definitions,
    { ids: idsOf(editor.nodes), last: lastNodeId(editor) },
    (before, { definitions: _, ...subgraph }) => {
      const { idOf, taken, ...graph } = openGraph(before, byId, {
        nodes: firstOfEach(subgraph.nodes, ({ id }) => `${id}`),
        links: subgraph.links
      })
      return [taken, { idOf, subgraph: linkedTo(subgraph, graph) }] as const
    }
  )
  const renames = new Map(Array.map(opened, ({ idOf, subgraph }) => [subgraph.id, idOf] as const))
  const renamed = (nodes: ReadonlyArray<Node>): ReadonlyArray<Node> =>
    Array.map(nodes, (node) => {
      const idOf = renames.get(node.type)
      return idOf === undefined ? node : naming(node, idOf)
    })
  const subgraphs = Array.map(opened, ({ subgraph }) => ({ ...subgraph, nodes: renamed(subgraph.nodes) }))
  const taken = { ids: idsOf(Array.flatMap(subgraphs, (each) => each.nodes)), last }
  const { links, nodes } = openGraph(taken, byId, editor)
  return { ...editor, nodes: renamed(nodes), links, definitions: { ...editor.definitions, subgraphs } }
}

export const decodeLabel = Schema.decodeUnknownOption(Schema.NonEmptyString)

// The label a workflow has for the widget of this name, which it keeps on the
// input beside it.
export const renamed = (inputs: ReadonlyArray<InputSlot> | undefined, name: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(inputs ?? [], (input) =>
      Option.exists(decodeWidgetName(input.widget), (widget) => widget.name === name)
    ),
    (input) => decodeLabel(input["label"])
  )

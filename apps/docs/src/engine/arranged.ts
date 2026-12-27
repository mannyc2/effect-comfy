/**
 * A workflow's file with its nodes where a page has them, for ComfyUI's editor
 * to open it like that. Its values, wires, titles and notes stay what they are.
 */
import { Array, Effect, Option, Order, Predicate, Record, Schema, String, Struct } from "effect"
import type { ApiWorkflow, EditorWorkflow } from "effect-comfy/workflow"
import type { Box, Doc, Level } from "../data/Doc.ts"
import type { Placement, Placements } from "../data/Placements.ts"
import type { Specs } from "./code.ts"
import { levelsOf } from "./levels.ts"

type File = EditorWorkflow.EditorWorkflow
type Node = EditorWorkflow.Node
type Link = EditorWorkflow.Link

/** The file has where a node is, and how large, without its title bar. */
const titleBar = 30

/** Between a workflow and its notes, and from one note to the next. */
const gap = 60

const Pair = Schema.Union([
  Schema.TupleWithRest(Schema.Tuple([Schema.Finite, Schema.Finite]), [Schema.Unknown]),
  Schema.Struct({ 0: Schema.Finite, 1: Schema.Finite })
])
const decodePair = Schema.decodeUnknownOption(Pair)
const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)))
const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
const isCollapsed = Schema.is(Schema.Struct({ flags: Schema.Struct({ collapsed: Schema.Literal(true) }) }))

const pairOf = (value: unknown) => Option.getOrElse(decodePair(value), () => ({ 0: 0, 1: 0 }))

/** Editors before 1.42 saved all places and sizes 1.2 times larger while Nodes 2.0 was on. */
const scaleOf = ({ extra }: File): number => (extra?.["workflowRendererVersion"] === "Vue" ? 1 / 1.2 : 1)

type Levels = Doc["levels"]

/** How high a node is in the editor, which has no picture of what is in a subgraph. */
const heightIn =
  (levels: Levels) =>
  ({ box, id }: Level["nodes"][number]): number =>
    Option.match(
      Array.findFirst(levels, (level) => level.id === id),
      { onNone: () => box.height, onSome: ({ shown }) => (shown === undefined ? box.height : shown.y - box.y) }
    )

/**
 * A page leaves out the sockets that nothing is wired to, and the editor has
 * them all, so some nodes are higher there. This gives what everything at a
 * height moves down by, for nothing to be over another: all columns move alike,
 * and what was side by side still is.
 */
const roomOn = (level: Level, real: Levels): ((y: number) => number) => {
  const inEditor = Array.findFirst(real, ({ id }) => id === level.id)
  const heights = new Map(
    Array.map(Option.isSome(inEditor) ? inEditor.value.nodes : [], (node) => [node.id, heightIn(real)(node)] as const)
  )
  const steps: Array<{ readonly from: number; readonly by: number }> = []
  // The steps go up, so the last one above is the one that counts.
  const at = (y: number): number =>
    Option.match(
      Array.findLast(steps, ({ from }) => from <= y),
      { onNone: () => 0, onSome: ({ by }) => by }
    )
  const upwards = Array.sortWith(level.nodes, ({ box }) => box.y + box.height, Order.Number)
  for (const { box, id } of upwards) {
    const bottom = box.y + box.height
    const by = at(box.y) + Math.max(0, (heights.get(id) ?? 0) - box.height)
    if (by > at(bottom)) {
      steps.push({ from: bottom, by })
    }
  }
  return at
}

/** The box that a page has for each node of a canvas, by the node's place in the file's list. */
const boxesFor = (nodes: ReadonlyArray<Node>, level: Level): ReadonlyArray<Option.Option<Box>> => {
  const within = ({ id }: Node) => (level.id === "" ? `${id}` : `${level.id}:${id}`)
  const byId = new Map(Array.map(level.nodes, (node) => [node.id, node.box] as const))
  const own = new Set(Array.map(nodes, (item) => within(item)))
  // The editor gives a node in a subgraph another id if one with that id is somewhere else already. Its order stays.
  const renamed = Array.filter(level.nodes, ({ id }) => !own.has(id)).slice()
  return Array.map(nodes, (node) =>
    Option.orElse(Option.fromUndefinedOr(byId.get(within(node))), () => {
      const at = Array.findFirstIndex(renamed, ({ classType }) => classType === node.type)
      return Option.flatMap(at, (index) => Option.map(Array.head(renamed.splice(index, 1)), ({ box }) => box))
    })
  )
}

/**
 * The page leaves out notes, which nothing is wired to. They go in a column to
 * the left of all the rest, in the order that they were in.
 */
const beside = (notes: ReadonlyArray<Node>, { x, y }: Box, scale: number): ReadonlyArray<Node> =>
  Array.reduce(
    Array.sortWith(notes, (note) => pairOf(note["pos"])[1], Order.Number),
    { top: y, placed: Array.empty<Node>() },
    ({ placed, top }, note) => {
      const { 0: width, 1: height } = pairOf(note["size"])
      const size = [width * scale, height * scale] as const
      return {
        top: top + titleBar + size[1] + gap,
        placed: [...placed, { ...note, pos: [x - gap - size[0], top + titleBar], size }]
      }
    }
  ).placed

interface Canvas {
  readonly level: Level
  /** Without the picture that a page has in a subgraph's node. */
  readonly heightOf: (node: Level["nodes"][number]) => number
  readonly room: (y: number) => number
}

const nodesOn = (nodes: ReadonlyArray<Node>, { heightOf, level, room }: Canvas, scale: number): ReadonlyArray<Node> => {
  const boxed = Array.zip(
    nodes,
    boxesFor(nodes, {
      ...level,
      nodes: Array.map(level.nodes, (node) => ({ ...node, box: { ...node.box, height: heightOf(node) } }))
    })
  )
  const notes = beside(
    Array.getSomes(Array.map(boxed, ([node, box]) => (Option.isNone(box) ? Option.some(node) : Option.none()))),
    level.box,
    scale
  )
  const byId = new Map(Array.map(notes, (note) => [note.id, note] as const))
  return Array.map(boxed, ([node, box]) =>
    Option.match(box, {
      onNone: () => byId.get(node.id) ?? node,
      onSome: ({ height, width, x, y }): Node => {
        const { 0: wide, 1: high } = pairOf(node["size"])
        return {
          ...node,
          pos: [x, y + room(y) + titleBar],
          // What is folded away is as large as before when someone opens it.
          size: isCollapsed(node) ? [wide * scale, high * scale] : [width, height - titleBar]
        }
      }
    })
  )
}

const isRecord = (link: Link): link is Extract<Link, { readonly origin_id: unknown }> =>
  Predicate.hasProperty(link, "origin_id")

/** Without the dots that led it around the nodes where they were. */
const straight = (link: Link): Link => {
  if (!isRecord(link)) {
    return link
  }
  const { parentId: _, ...rest } = link
  return rest
}

const groupsOn = (groups: unknown, placed: Placement["groups"], room: Canvas["room"]): unknown =>
  Option.match(decodeList(groups), {
    onNone: () => groups,
    onSome: (all) =>
      Array.map(all, (group, index) =>
        Option.match(Record.get(placed, `${index}`), {
          onNone: () => group,
          onSome: ({ height, width, x, y }) => {
            const [top, bottom] = [y + room(y), y + height + room(y + height)]
            return { ...group, bounding: [x, top, width, bottom - top] }
          }
        })
      )
  })

/** The editor shows all of the workflow if a file doesn't say what part it had on screen. */
const extraFor = (extra: unknown): unknown =>
  Option.match(decodeRecord(extra), {
    onNone: () => extra,
    onSome: (all) => ({
      ...Struct.omit(all, ["ds", "reroutes", "linkExtensions"]),
      ...(Record.has(all, "workflowRendererVersion") && { workflowRendererVersion: "LG" })
    })
  })

/** Where a page shows what is in each subgraph: by the ids of the nodes on the way there. */
const pathsIn = (editor: File): ReadonlyMap<string, string> => {
  const byId = new Map(Array.map(editor.definitions?.subgraphs ?? [], (each) => [each.id, each] as const))
  const paths = new Map<string, string>()
  const walk = (nodes: ReadonlyArray<Node>, within: string): void => {
    for (const { id, type } of nodes) {
      const inner = byId.get(type)
      // Two nodes can have the same one inside. The page has both, and the file has one place for it.
      if (inner !== undefined && !paths.has(type)) {
        const path = String.isEmpty(within) ? `${id}` : `${within}:${id}`
        paths.set(type, path)
        walk(inner.nodes, path)
      }
    }
  }
  walk(editor.nodes, "")
  return paths
}

/** `real` has how high the nodes are in the editor. */
const write = (editor: File, levels: Levels, placements: Placements, real: Levels): File => {
  const canvasOf = (level: Level): Canvas => ({ level, heightOf: heightIn(levels), room: roomOn(level, real) })
  const scale = scaleOf(editor)
  const paths = pathsIn(editor)
  const groupsAt = (path: string) =>
    Option.getOrElse(
      Option.map(Record.get(placements, path), ({ groups }) => groups),
      () => ({})
    )
  const first = canvasOf(levels[0])
  const { definitions, links } = editor
  return {
    ...Struct.omit(editor, ["definitions", "floatingLinks", "links", "reroutes"]),
    nodes: nodesOn(editor.nodes, first, scale),
    ...(links !== undefined && { links: Array.map(links, (link) => straight(link)) }),
    groups: groupsOn(editor["groups"], groupsAt(""), first.room),
    extra: Option.getOrElse(decodeRecord(extraFor(editor.extra ?? {})), () => ({})),
    ...(definitions !== undefined && {
      definitions: {
        ...definitions,
        subgraphs: Array.map(definitions.subgraphs ?? [], (subgraph) => {
          const path = paths.get(subgraph.id)
          const canvas = Option.map(
            Array.findFirst(levels, ({ id }) => id === path),
            (level) => canvasOf(level)
          )
          if (path === undefined || Option.isNone(canvas)) {
            return subgraph
          }
          const { level, room } = canvas.value
          const panel = (own: unknown, id: "-10" | "-20") => ({
            ...Option.getOrElse(decodeRecord(own), () => ({ id: Number(id) })),
            ...Record.getSomes({
              bounding: Option.map(
                Array.findFirst(level.nodes, (node) => node.id === `${path}:${id}`),
                ({ box: { height, width, x, y } }) => [x, y + room(y), width, height]
              )
            })
          })
          const { floatingLinks: _wires, reroutes: _points, ...own } = subgraph
          return {
            ...own,
            nodes: nodesOn(subgraph.nodes, canvas.value, scale),
            ...(subgraph.links !== undefined && { links: Array.map(subgraph.links, (link) => straight(link)) }),
            groups: groupsOn(subgraph["groups"], groupsAt(path), room),
            inputNode: panel(subgraph["inputNode"], "-10"),
            outputNode: panel(subgraph["outputNode"], "-20"),
            ...(subgraph["extra"] !== undefined && { extra: extraFor(subgraph["extra"]) })
          }
        })
      }
    })
  }
}

export const arranged = Effect.fnUntraced(function* (options: {
  readonly editor: File
  /** What the file runs as. */
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly specs: Specs
  /** What the page has of it, and where. */
  readonly levels: Levels
  readonly placements: Placements
}) {
  const { editor, levels, placements, specs, workflow } = options
  const { levels: real } = yield* levelsOf({
    editor: write(editor, levels, placements, levels),
    workflow,
    specs,
    shown: [],
    changes: {},
    arrangement: "saved",
    placements: {}
  })
  return write(editor, levels, placements, real)
})

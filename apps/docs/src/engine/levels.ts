/** A workflow's canvases as data: the drawing of each, and where every node, row, socket and wire is on it. */
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { Base64 } from "effect/encoding"
import { Scene } from "effect-diagram"
import { WorkflowGeometry, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { ApiWorkflow, type EditorWorkflow } from "effect-comfy/workflow"
import {
  type Arrangement,
  type Box,
  edge,
  type Group,
  type Input,
  type Key,
  type Level,
  type Node,
  type Output,
  type Result,
  type Value,
  type Wire
} from "../data/Doc.ts"
import type { Shown } from "../data/Original.ts"
import type { Changes } from "./changes.ts"
import { withValues } from "./drawn.ts"
import { isValue, type Specs, typeOfOutput } from "./code.ts"
import type { Placement, Placements } from "../data/Placements.ts"
import { placed as laidOut, placementOf } from "./placement.ts"
import { framed, placing } from "./placing.ts"

const round = (value: number): number => Math.round(value * 10) / 10
const boxed = ({ height, width, x, y }: Box): Box => ({
  x: round(x),
  y: round(y),
  width: round(width),
  height: round(height)
})

// The library puts a picture's bytes in a drawing. These stand for them, until the page's own is put in their place.
const standFor = (text: string): string => Base64.encode(text)
const picture = (stand: string, { height, width }: Pick<Box, "width" | "height">): WorkflowView.Picture => ({
  mime: "image/webp",
  data: standFor(stand),
  width,
  height
})
type Image = Extract<Scene.Mark, { readonly _tag: "Image" }>
const standsFor = (mark: Scene.Mark, stand: string): mark is Image =>
  Predicate.isTagged(mark, "Image") && String.endsWith(mark.href, `,${standFor(stand)}`)

const addressOf = (mark: Scene.Mark, shown: ReadonlyArray<Shown>): Option.Option<string> =>
  Option.map(
    Array.findFirst(shown, ({ href }) => standsFor(mark, href)),
    ({ href }) => href
  )

// A drawing loads what is on this site. A picture that someone opened is only on the page, over the drawing.
const isOnSite = (href: string): boolean => String.startsWith(href, "/")

const withAddresses = (marks: ReadonlyArray<Scene.Mark>, shown: ReadonlyArray<Shown>): ReadonlyArray<Scene.Mark> =>
  Array.flatMap(marks, (mark) =>
    Option.match(addressOf(mark, shown), {
      onNone: () => [mark],
      onSome: (href) => (isOnSite(href) ? [{ ...mark, href }] : [])
    })
  )

type Levels = Array.NonEmptyReadonlyArray<Level>

/** What is in a subgraph, as large as it is on its own canvas. A view shows it as the picture of the subgraph's node. */
interface Inner {
  readonly node: string
  readonly levels: Levels
}

const nodeIn = ({ nodes }: Level, id: string): Option.Option<Node> => Array.findFirst(nodes, (node) => node.id === id)

/** The inputs that an output on this canvas comes to in the end, past reroutes and into the subgraphs on it. */
const reach = (level: Level, source: string, output: number): ReadonlyArray<Key> => {
  const wires = Array.filter(level.wires, ({ from }) => from.node === source && from.output === output)
  return Array.flatMap(wires, ({ to }): ReadonlyArray<Key> => {
    const node = Option.getOrUndefined(nodeIn(level, to.node))
    if (node?.kind === "Reroute") {
      return reach(level, node.id, 0)
    }
    if (node?.kind === "Subgraph") {
      return Option.match(
        Array.findFirst(node.inputs, ({ key }) => key === to.key),
        { onNone: () => [], onSome: ({ sets = [] }) => sets }
      )
    }
    return node?.runs === true ? [to] : []
  })
}

/** The inputs inside a subgraph that one of its own is for, by way of the panel on its canvas. */
const setsOf = (level: Level, index: number): ReadonlyArray<Key> =>
  Option.match(
    Array.findFirst(level.nodes, ({ kind }) => kind === "Inputs"),
    { onNone: () => [], onSome: ({ id }) => reach(level, id, index) }
  )

const roomFor = ({ levels: [{ box }] }: Inner): Pick<Box, "width" | "height"> => ({
  width: Math.round(box.width + 2 * edge),
  height: Math.round(box.height + 2 * edge)
})
const pathOf = (numbers: ReadonlyArray<number>): string => {
  const at = Array.map(numbers, (each) => `${round(each)}`)
  return `M${Array.join(Array.take(at, 2), " ")}C${Array.join(Array.drop(at, 2), " ")}`
}

export interface Opened {
  readonly editor: EditorWorkflow.EditorWorkflow
  /** With the changes in it. */
  readonly workflow: ApiWorkflow.Nodes
  readonly specs: Specs
  readonly shown: ReadonlyArray<Shown>
  /** What someone set to something else than the editor's file has. */
  readonly changes: Changes
  readonly arrangement: Arrangement
  /** Where everything is, if that is known. */
  readonly placements: Placements
}

interface Drawn {
  readonly levels: Levels
  readonly placements: Placements
}

const levelOf = Effect.fnUntraced(function* (
  { arrangement, changes, placements, shown, specs, workflow }: Opened,
  bare: WorkflowView.WorkflowView,
  id: string,
  inner: ReadonlyArray<Inner>
) {
  const within = (node: string) => (id === "" ? node : `${id}:${node}`)
  const slots = new Map(Array.map(bare.nodes, (node) => [node.id, node.inputs] as const))
  /** What an input of a subgraph's node is for. */
  const setsAt = (node: string, key: string): ReadonlyArray<Key> =>
    Option.getOrElse(
      Option.map(
        Option.all({
          own: Array.findFirst(inner, (each) => each.node === node),
          index: Array.findFirstIndex(slots.get(node) ?? [], ({ name }) => name === key)
        }),
        ({ index, own: { levels } }) => setsOf(levels[0], index)
      ),
      () => []
    )
  const valueFor = (node: string, widget: string): Option.Option<Value> =>
    Option.firstSomeOf(
      Array.map([{ node: within(node), key: widget }, ...setsAt(node, widget)], ({ key, node: own }) =>
        Option.flatMap(Record.get(changes, own), (values) => Record.get(values, key))
      )
    )
  const pictures = Record.fromEntries([
    ...Array.map(shown, (each) => [each.node, picture(each.href, each)] as const),
    ...Array.map(inner, (each) => [each.node, picture(each.node, roomFor(each))] as const)
  ])
  const pictured = WorkflowView.withPictures(
    Record.isEmptyRecord(changes) ? bare : withValues(bare, specs, (node, widget) => valueFor(node, widget)),
    pictures
  )
  const known = Record.get(placements, id)
  const view = Option.isSome(known)
    ? laidOut(pictured, known.value)
    : yield* WorkflowImage.place(pictured, placing[arrangement])
  const { bounds, groups, links, nodes, picture: at } = yield* WorkflowGeometry.make(view, framed)
  const drawn = yield* WorkflowImage.scene(view, framed)
  // Under a picture is its size, which says nothing of a canvas.
  const sizes = Array.map(inner, (each) => `${roomFor(each).width} \u{d7} ${roomFor(each).height}`)
  const isInner = (mark: Scene.Mark) =>
    Array.some(inner, ({ node }) => standsFor(mark, node)) ||
    (Predicate.isTagged(mark, "Text") && Array.some(mark.lines, (line) => Array.contains(sizes, line)))
  const scene = Scene.modify(drawn, ({ marks }) => ({
    marks: withAddresses(
      Array.filter(marks, (mark) => !isInner(mark)),
      shown
    )
  }))
  const placed = Array.map(nodes, (node): Node => {
    const { box, inputs, kind, outputs, widgets } = node
    const own = Record.get(workflow, within(node.id))
    const keys = Array.dedupe([
      ...Option.match(own, { onNone: () => [], onSome: (each) => Record.keys(each.inputs) }),
      ...Array.map(inputs, ({ name }) => name),
      ...Array.map(widgets, ({ name }) => name)
    ])
    return {
      id: within(node.id),
      title: node.title,
      classType: node.classType,
      kind,
      type: Option.getOrElse(
        Option.map(
          Option.orElse(Array.head(outputs), () => Array.head(inputs)),
          ({ type }) => type
        ),
        () => ""
      ),
      header: node.header,
      body: node.body,
      box: boxed(box),
      runs: Option.isSome(own),
      inputs: Array.map(keys, (key): Input => {
        const slot = Array.findFirst(inputs, ({ name }) => name === key)
        const sets = kind === "Subgraph" ? setsAt(node.id, key) : []
        const value = Option.orElse(
          Option.flatMap(own, (each) => Record.get(each.inputs, key)),
          () =>
            Option.flatMap(Array.head(sets), (first) =>
              Option.flatMap(Record.get(workflow, first.node), (each) => Record.get(each.inputs, first.key))
            )
        )
        const from = Option.map(
          Option.flatMap(
            Option.filter(value, () => sets.length === 0),
            (link) => ApiWorkflow.followLink(workflow, link)
          ),
          (source) => ({ node: source.id, output: source.slot })
        )
        const type = Option.orElse(
          Option.flatMap(from, (source) => typeOfOutput(workflow, specs, source.node, source.output)),
          () => Option.map(slot, (each) => each.type)
        )
        return {
          key,
          type: Option.getOrElse(type, () => ""),
          ...Record.getSomes({
            row: Option.map(
              Option.flatMap(
                Array.findFirst(widgets, ({ name }) => name === key),
                (each) => each.box
              ),
              (row) => boxed(row)
            )
          }),
          ...Record.getSomes({ socket: Option.flatMap(slot, (each) => each.at) }),
          ...Record.getSomes({ value: Option.filter(value, (one) => isValue(one)) }),
          ...Record.getSomes({ from }),
          ...(sets.length > 0 && {
            sets,
            ...Record.getSomes({
              label: Option.filter(
                Option.map(
                  Array.findFirst([...inputs, ...widgets], ({ name }) => name === key),
                  (each) => each.label
                ),
                (label) => label !== key
              )
            })
          })
        }
      }),
      outputs: Array.map(outputs, ({ at: socket, label, type }): Output => ({
        name: label,
        type,
        ...Record.getSomes({ socket })
      }))
    }
  })
  const keyOf = ({ nodeId, slot }: WorkflowView.End) =>
    Option.map(
      Option.flatMap(
        Array.findFirst(nodes, (node) => node.id === nodeId),
        ({ inputs }) => Array.get(inputs, slot)
      ),
      ({ name }) => name
    )
  const wires = Array.getSomes(
    Array.map(links, ({ color, from, id: link, path, to, type }) =>
      Option.map(Option.all([path, keyOf(to)]), ([way, key]): Wire => ({
        id: link,
        from: { node: within(from.nodeId), output: from.slot },
        to: { node: within(to.nodeId), key },
        type,
        color,
        path: pathOf(way)
      }))
    )
  )
  const result = Array.findFirst(drawn.marks, (mark) =>
    Predicate.isTagged(mark, "Image") && mark.part !== undefined
      ? Option.map(addressOf(mark, shown), (href): Result => ({
          node: within(String.replace(mark.part ?? "", "node-", "")),
          href,
          box: boxed(mark)
        }))
      : Option.none()
  )
  const level: Level = {
    id,
    title: Option.getOrElse(
      Option.map(view.inside, ({ title }) => title),
      () => ""
    ),
    box: boxed(bounds),
    drawing: { at: { x: round(-at.x), y: round(-at.y) }, scene },
    groups: Array.map(groups, ({ box, color, title }): Group => ({ title, color, box: boxed(box) })),
    nodes: placed,
    wires,
    ...Record.getSomes({ result })
  }
  const smaller = Array.flatMap(inner, ({ levels: [first, ...rest], node }) => {
    const place = Array.findFirst(drawn.marks, (mark): mark is Image => standsFor(mark, node))
    return [
      {
        ...first,
        ...Record.getSomes({
          shown: Option.map(place, ({ height, width, x, y }) => boxed({ x, y, width, height }))
        })
      },
      ...rest
    ]
  })
  const own: Placement = Option.getOrElse(known, () => placementOf(view))
  return { levels: [level, ...smaller] satisfies Levels, placement: own }
})

/** The workflow's own canvas, and then what is in each of its subgraphs, those in one right after it. */
export const levelsOf = Effect.fnUntraced(function* (opened: Opened) {
  const { arrangement, editor, specs } = opened
  // A note says where to get the models, which a page says better, and takes the room of three nodes.
  const bare = (view: WorkflowView.WorkflowView) => (arrangement === "saved" ? view : WorkflowView.withoutNotes(view))
  const inside = Effect.fnUntraced(function* (
    view: WorkflowView.WorkflowView,
    id: string
  ): Effect.fn.Return<
    Drawn,
    Effect.Error<ReturnType<typeof levelOf>> | WorkflowView.UnknownName | WorkflowView.AmbiguousName,
    Effect.Services<ReturnType<typeof levelOf>>
  > {
    const subgraphs = Array.filter(view.nodes, ({ kind }) => kind === "Subgraph")
    const inner = yield* Effect.forEach(subgraphs, (node) => {
      const name = id === "" ? node.id : `${id}:${node.id}`
      return Effect.map(
        Effect.flatMap(WorkflowView.makeInside(editor, specs, name), (each) => inside(bare(each), name)),
        (drawn) => ({ node: node.id, ...drawn })
      )
    })
    const { levels, placement } = yield* levelOf(opened, view, id, inner)
    return {
      levels,
      placements: Array.reduce(inner, Record.singleton(id, placement), (all, each): Placements => ({
        ...all,
        ...each.placements
      }))
    }
  })
  return yield* inside(bare(yield* WorkflowView.make(editor, specs)), "")
})

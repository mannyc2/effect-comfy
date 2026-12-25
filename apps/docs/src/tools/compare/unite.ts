/**
 * Two workflows as one, for the library to lay out and draw. What is the same
 * in both is folded, what is set to something else shows only that, each
 * value in a row of its own, and what only one of them has is there in full.
 */
import { Array, Option, Record } from "effect"
import { WorkflowView } from "effect-comfy/draw"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { Pair, Unlike, Whose } from "./pairs.ts"
import { telling } from "./pairs.ts"
import { type Cell, sidesOf, textOf, whole } from "./texts.ts"

type View = WorkflowView.WorkflowView
type Node = View["nodes"][number]
type Slot = Node["inputs"][number]
type Widget = Node["widgets"][number]

const { WidgetKind } = WorkflowView

/** The values of an input that differs, as the rows of a node show them. */
export interface Row {
  readonly key: string
  readonly a?: Cell
  readonly b?: Cell
}

const valueOf = (nodes: ApiWorkflow.Nodes, value: unknown): Option.Option<string> =>
  value === undefined || Option.isSome(ApiWorkflow.followLink(nodes, value)) ? Option.none() : Option.some(textOf(value))

/** What differs in a node of both, but for its wires, which are to be seen. */
const rowsOf = (unlike: ReadonlyArray<Unlike>, workflows: Sides<ApiWorkflow.Nodes>): ReadonlyArray<Row> =>
  Array.filter(
    Array.map(unlike, ({ a, b, key }): Row => ({
      key,
      ...sidesOf(valueOf(workflows.a, a), valueOf(workflows.b, b))
    })),
    ({ a, b }) => a !== undefined || b !== undefined
  )

export interface Sides<A> {
  readonly a: A
  readonly b: A
}

/** A line of a node that is as high as each value in it, and wide enough for its name beside either. */
const line = (key: string, side: "a" | "b", cell: Cell): Widget => ({
  name: `${key}/${side}`,
  label: key,
  linked: false,
  promoted: false,
  advanced: false,
  control: Option.none(),
  kind: WidgetKind.Text({ text: whole(cell) })
})

const linesOf = ({ a, b, key }: Row): ReadonlyArray<Widget> => [
  ...(a === undefined ? [] : [line(key, "a", a)]),
  ...(b === undefined ? [] : [line(key, "b", b)])
]

/** A socket beside no value, so that a wire comes to the same place whatever the rows do. */
const bare = (slot: Slot): Slot => ({ ...slot, linked: true, widget: Option.none(), advanced: false })

const linkedIn = ({ inputs }: Node): ReadonlyArray<Slot> => Array.filter(inputs, ({ linked }) => linked)

const bySlot = (one: Slot, other: Slot): boolean => one.name === other.name

// Of a long text, enough to know it by.
const most = 150
const shortened = (widget: Widget): Widget =>
  WidgetKind.$is("TextBox")(widget.kind) && widget.kind.text.length > most
    ? { ...widget, kind: { ...widget.kind, text: `${widget.kind.text.slice(0, most).trimEnd()}…` } }
    : widget

/** All that a node is set to and wired to, but for what the editor folds away. */
const full = (node: Node, label: string): Node => ({
  ...node,
  collapsed: false,
  badge: Option.some(label),
  inputs: Array.map(linkedIn(node), (slot) => ({ ...slot, advanced: false })),
  widgets: Array.map(
    Array.filter(node.widgets, ({ advanced, linked }) => linked || !advanced),
    (widget) => shortened({ ...widget, advanced: false })
  )
})

const nodeIn = ({ nodes }: View, id: string): Option.Option<Node> => Array.findFirst(nodes, (node) => node.id === id)

export interface United {
  readonly view: View
  readonly rows: Readonly<Record<string, ReadonlyArray<Row>>>
  /** Whose each wire is, by its id. */
  readonly wires: Readonly<Record<string, Whose>>
}

/** Both views have the names of the drawing for their nodes. */
export const unite = (options: {
  readonly pairs: ReadonlyArray<Pair>
  readonly views: Sides<View>
  readonly workflows: Sides<ApiWorkflow.Nodes>
  /** What each of the two is called, over a node that only it has. */
  readonly labels: Sides<string>
}): United => {
  const { labels, pairs, views, workflows } = options
  const nodes = Array.getSomes(
    Array.map(pairs, (pair) => {
      if (pair.whose !== "both") {
        const side = pair.whose
        return Option.map(nodeIn(views[side], pair.id), (node) => ({ node: full(node, labels[side]), rows: Array.empty<Row>() }))
      }
      return Option.map(Option.all([nodeIn(views.a, pair.id), nodeIn(views.b, pair.id)]), ([one, other]) => {
        const inputs = Array.map(Array.unionWith(linkedIn(other), linkedIn(one), bySlot), bare)
        const unlike = telling(pair)
        const rows = rowsOf(unlike, workflows)
        const isSame = unlike.length === 0
        return {
          node: {
            ...other,
            collapsed: isSame,
            inputs,
            widgets: isSame ? [] : Array.flatMap(rows, linesOf)
          },
          rows
        }
      })
    })
  )
  const placeOf = new Map(
    Array.flatMap(nodes, ({ node: { id, inputs } }) => Array.map(inputs, ({ name }, slot) => [`${id} ${name}`, slot] as const))
  )
  const linksIn = (view: View) =>
    Array.getSomes(
      Array.map(view.links, (link) =>
        Option.gen(function* () {
          const { nodeId, slot } = link.to
          const { name } = yield* Option.flatMap(nodeIn(view, nodeId), ({ inputs }) => Array.get(inputs, slot))
          const place = yield* Option.fromUndefinedOr(placeOf.get(`${nodeId} ${name}`))
          return { ...link, id: `${link.from.nodeId}.${link.from.slot} ${nodeId}.${name}`, to: { nodeId, slot: place } }
        })
      )
    )
  const [inA, inB] = [linksIn(views.a), linksIn(views.b)]
  const isIn = (links: typeof inA, id: string) => Array.some(links, (link) => link.id === id)
  const links = Array.dedupeWith([...inA, ...inB], (one, other) => one.id === other.id)
  return {
    view: { ...views.b, nodes: Array.map(nodes, ({ node }) => node), links, groups: [] },
    rows: Record.fromEntries(Array.map(nodes, ({ node, rows }) => [node.id, rows] as const)),
    wires: Record.fromEntries(
      Array.map(links, ({ id }): readonly [string, Whose] => [
        id,
        isIn(inA, id) ? (isIn(inB, id) ? "both" : "a") : "b"
      ])
    )
  }
}

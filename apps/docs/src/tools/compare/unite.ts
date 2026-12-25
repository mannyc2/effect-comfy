/**
 * Two workflows as one, for the library to lay out and draw, and each of them
 * alone in the same form. What is the same in both is folded, what is set to
 * something else shows only that, and what only one of them has is there in
 * full.
 */
import { Array, Option, Record } from "effect"
import { WorkflowView } from "effect-comfy/draw"
import type { Pair, Unlike } from "./pairs.ts"
import { asked, telling } from "./pairs.ts"
import { type Cell, sidesOf, whole } from "./texts.ts"

type View = WorkflowView.WorkflowView
type Node = View["nodes"][number]
type Slot = Node["inputs"][number]
type Widget = Node["widgets"][number]

const { WidgetKind } = WorkflowView

export interface Sides<A> {
  readonly a: A
  readonly b: A
}
/** The one, the other, or what both have together. */
export type State = "a" | "both" | "b"

/** What an input says on each side, in words that a row has room for. */
export interface Row {
  readonly key: string
  readonly a?: Cell
  readonly b?: Cell
}

const text = (key: string, label: string, words: string): Widget => ({
  name: key,
  label,
  linked: false,
  promoted: false,
  advanced: false,
  control: Option.none(),
  kind: WidgetKind.Text({ text: words })
})

/** Two values that fit into one row, with the way from one to the other between them. */
const room = 22
const way = "\u{2192}"

const linesOf = ({ a, b, key }: Row, state: State): ReadonlyArray<Widget> => {
  const [one, other] = [a === undefined ? undefined : whole(a), b === undefined ? undefined : whole(b)]
  if (state !== "both") {
    const own = state === "a" ? one : other
    return own === undefined ? [] : [text(key, key, own)]
  }
  if (one === undefined || other === undefined) {
    const only = one === undefined ? `${way} ${other ?? ""}` : `${one} ${way} not set`
    return [text(key, key, only)]
  }
  return one.length + other.length <= room
    ? [text(key, key, `${one} ${way} ${other}`)]
    : [text(key, key, one), text(`${key} next`, "", `${way} ${other}`)]
}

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
const full = (node: Node): Node => ({
  ...node,
  collapsed: false,
  inputs: Array.map(linkedIn(node), (slot) => ({ ...slot, advanced: false })),
  widgets: Array.map(
    Array.filter(node.widgets, ({ advanced, linked }) => linked || !advanced),
    (widget) => shortened({ ...widget, advanced: false })
  )
})

const nodeIn = ({ nodes }: View, id: string): Option.Option<Node> => Array.findFirst(nodes, (node) => node.id === id)

export interface United {
  readonly views: Readonly<Record<State, View>>
  /** The one with both, with room over the nodes that only one has to say whose they are. */
  readonly roomy: View
  /** The nodes and wires that are different, by the ids that the views have for them. */
  readonly loud: { readonly nodes: ReadonlyArray<string>; readonly links: ReadonlyArray<string> }
}

/** Both views have the names of the drawing for their nodes. */
export const unite = (options: {
  readonly pairs: ReadonlyArray<Pair>
  readonly views: Sides<View>
  /** What an input says on one side, or none for a wire that is to be seen. */
  readonly says: (side: "a" | "b", unlike: Unlike) => Option.Option<string>
}): United => {
  const { pairs, says, views } = options
  const isOnlyAsked = Array.every(pairs, (pair) => pair.whose === "both" && telling(pair).length === 0)
  const shownOf = (pair: Pair) => (isOnlyAsked ? asked(pair) : telling(pair))
  const rowOf = (unlike: Unlike): Row => {
    const [a, b] = [says("a", unlike), says("b", unlike)]
    return { key: unlike.key, ...sidesOf(a, b) }
  }
  const nodeFor = (pair: Pair, state: State): Option.Option<Node> => {
    if (pair.whose !== "both") {
      return state === "both" || state === pair.whose
        ? Option.map(nodeIn(views[pair.whose], pair.id), (node) =>
            full(node)
          )
        : Option.none()
    }
    return Option.map(Option.all([nodeIn(views.a, pair.id), nodeIn(views.b, pair.id)]), ([one, other]) => {
      const own = state === "a" ? linkedIn(one) : state === "b" ? linkedIn(other) : []
      const inputs = Array.map(state === "both" ? Array.unionWith(linkedIn(other), linkedIn(one), bySlot) : own, bare)
      const unlike = shownOf(pair)
      return {
        ...other,
        collapsed: unlike.length === 0,
        inputs,
        widgets: Array.flatMap(unlike, (each) => linesOf(rowOf(each), state))
      }
    })
  }
  const linksOf = (view: View, nodes: ReadonlyArray<Node>) => {
    const placeOf = new Map(
      Array.flatMap(nodes, ({ id, inputs }) => Array.map(inputs, ({ name }, slot) => [`${id} ${name}`, slot] as const))
    )
    return Array.getSomes(
      Array.map(view.links, (link) =>
        Option.gen(function* () {
          const { nodeId, slot } = link.to
          const { name } = yield* Option.flatMap(nodeIn(view, nodeId), ({ inputs }) => Array.get(inputs, slot))
          const place = yield* Option.fromUndefinedOr(placeOf.get(`${nodeId} ${name}`))
          return { ...link, id: `${link.from.nodeId}.${link.from.slot} ${nodeId}.${name}`, to: { nodeId, slot: place } }
        })
      )
    )
  }
  const viewOf = (state: State): View => {
    const nodes = Array.getSomes(Array.map(pairs, (pair) => nodeFor(pair, state)))
    const links =
      state === "both"
        ? Array.dedupeWith([...linksOf(views.a, nodes), ...linksOf(views.b, nodes)], (one, other) => one.id === other.id)
        : linksOf(views[state], nodes)
    return { ...views.b, nodes, links, groups: [] }
  }
  const all = { a: viewOf("a"), both: viewOf("both"), b: viewOf("b") }
  const lonely = new Set(Array.map(Array.filter(pairs, ({ whose }) => whose !== "both"), ({ id }) => id))
  const [inA, inB] = [
    new Set(Array.map(all.a.links, ({ id }) => id)),
    new Set(Array.map(all.b.links, ({ id }) => id))
  ]
  return {
    views: all,
    roomy: {
      ...all.both,
      nodes: Array.map(all.both.nodes, (node) => (lonely.has(node.id) ? { ...node, badge: Option.some("one") } : node))
    },
    loud: {
      nodes: Array.map(
        Array.filter(pairs, (pair) => pair.whose !== "both" || shownOf(pair).length > 0),
        ({ id }) => id
      ),
      links: Array.filter(
        Array.map(all.both.links, ({ id }) => id),
        (id) => !inA.has(id) || !inB.has(id)
      )
    }
  }
}


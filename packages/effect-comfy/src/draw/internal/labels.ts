/**
 * What the editor shows of a hidden link: a label at each of its ends. From
 * LiteGraph's `linkBadges` (ComfyUI_frontend 1.61.13).
 */
import * as Color from "@effect-diagram/scene/Color"
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Array, Number, Option, Order, Record } from "effect"
import type { Measure } from "./look.ts"
import type { Box, End, Link, Point } from "../WorkflowView.ts"
import { brightness } from "./bodies.ts"
import type { Pen } from "./pen.ts"
import type { Wire } from "./wires.ts"

/**
 * A label and the socket it is tied to. Links hidden from one output under one
 * name share a label that counts them, of which `link` is the first, with up
 * to two more showing from `behind` it.
 */
export interface Label {
  readonly link: Link
  readonly side: "Output" | "Input"
  readonly end: End
  readonly socket: Point
  readonly text: string
  readonly box: Box
  readonly behind: number
  readonly faded: boolean
}

const height = 18
const padding = 6
const type = { size: 11 }

// How far a label is from its socket, and from the label above it.
const fromSocket = 14
const fromLabel = 4

// How far each label sticks out from under the one before it, down and to the right.
const step = 3

// As high as the tallest label, so one that starts in some row can only be in the
// way of those that start in the same row or in one beside it.
const rowHeight = height + 2 * step
const rowOf = (y: number): number => Math.floor(y / rowHeight)

const numeric = (id: string): number => Option.getOrElse(Number.parse(id), () => Infinity)

/** Everything a label covers, with those behind it. */
export const boxOf = ({ behind, box }: Pick<Label, "behind" | "box">): Box => ({
  ...box,
  width: box.width + behind * step,
  height: box.height + behind * step
})

/** An end of a hidden link, and where its socket is. */
export type HiddenEnd = Pick<Label, "link" | "side" | "end" | "socket">

interface Stack extends HiddenEnd {
  readonly links: ReadonlyArray<Link>
}

// The editor settles labels in this order, so that one in the way of another
// is always the one that keeps its place.
const inOrder = Array.sortBy<ReadonlyArray<Stack>>(
  Order.mapInput(Order.Number, ({ end }) => numeric(end.nodeId)),
  Order.mapInput(Order.String, ({ end }) => end.nodeId),
  Order.mapInput(Order.Number, ({ side }) => (side === "Output" ? 0 : 1)),
  Order.mapInput(Order.Number, ({ socket }) => socket.y),
  Order.mapInput(Order.Number, ({ end }) => end.slot),
  Order.mapInput(Order.Boolean, ({ link }) => Option.isSome(link.name)),
  Order.mapInput(Order.Number, ({ link }) => numeric(link.id))
)

const stacksOf = (ends: ReadonlyArray<HiddenEnd>): ReadonlyArray<Stack> => {
  const shared = Array.groupBy(ends, ({ end, link, side }) =>
    Array.join([side, end.nodeId, `${end.slot}`, Option.getOrElse(link.name, () => "")], "/")
  )
  return inOrder(
    Array.map(Record.values(shared), (each) => {
      const links = Array.sortWith(
        Array.map(each, ({ link }) => link),
        ({ id }) => numeric(id),
        Order.Number
      )
      return { ...Array.headNonEmpty(each), link: Array.headNonEmpty(links), links }
    })
  )
}

const textOf = ({ link, links }: Stack): string => {
  const types = Array.dedupe(Array.map(links, (each) => each.type))
  const name = Option.getOrElse(link.name, () => (types.length === 1 && link.type !== "" ? link.type : "*"))
  return links.length === 1 ? name : `${name} \u{d7}${links.length}`
}

/** The labels of the hidden links, each beside its socket or below the labels in its way. */
export const labelsOf = (wires: ReadonlyArray<Wire>, measure: Measure): ReadonlyArray<Label> =>
  labelsAt(
    Array.flatMap(
      Array.filter(wires, ({ link }) => link.hidden),
      ({ from, link, to }): ReadonlyArray<HiddenEnd> => [
        { link, side: "Output", end: link.from, socket: from },
        { link, side: "Input", end: link.to, socket: to }
      ]
    ),
    measure
  )

/** The labels of these ends of hidden links. */
export const labelsAt = (ends: ReadonlyArray<HiddenEnd>, measure: Measure): ReadonlyArray<Label> => {
  const labels: Array<Label> = []
  // Hundreds can be tied to one place, and a new one goes down past all of them.
  const rows = new Map<number, ReadonlyArray<readonly [placed: number, label: Label]>>()
  const inRow = (row: number) => rows.get(row) ?? []
  for (const stack of stacksOf(ends)) {
    const { end, link, side, socket } = stack
    const text = textOf(stack)
    const behind = Math.min(2, stack.links.length - 1)
    const width = measure(text, type) + 2 * padding
    const x = side === "Output" ? socket.x + fromSocket : socket.x - fromSocket - width
    const box = (y: number): Box => ({ x, y, width, height })
    const above = Option.filter(Array.last(labels), (last) => last.end.nodeId === end.nodeId && last.side === side)
    let y = Math.max(
      socket.y - height / 2,
      Option.match(above, { onNone: () => -Infinity, onSome: (last) => last.box.y })
    )
    // The first placed of those in its way.
    const inTheWay = () => {
      const own = boxOf({ behind, box: box(y) })
      const near = Array.flatMap([rowOf(y) - 1, rowOf(y), rowOf(y) + 1], (row) => inRow(row))
      const taken = Array.filter(near, ([, label]) => Geometry.overlaps(boxOf(label), own))
      return Array.head(Array.sortWith(taken, ([placed]) => placed, Order.Number))
    }
    for (let taken = inTheWay(); Option.isSome(taken); taken = inTheWay()) {
      const { height: tall, y: top } = boxOf(taken.value[1])
      y = top + tall + fromLabel
    }
    const faded = Array.every(stack.links, (each) => each.faded)
    const label = { link, side, end, socket, text, box: box(y), behind, faded }
    rows.set(rowOf(y), [...inRow(rowOf(y)), [labels.length, label]])
    labels.push(label)
  }
  return labels
}

/** Draws a label, tied to its socket. */
export const drawLabel = (pen: Pen, { behind, box, link, side, socket, text }: Label, color: string): void => {
  const ink = Option.exists(Color.rgba(color), (rgba) => brightness(rgba) > 140) ? "#000000" : "#ffffff"
  const middle = box.y + height / 2
  pen.part(`link-${link.id}`, "edge", "", () => {
    pen.line([socket, { x: side === "Output" ? box.x + 2 : box.x + box.width - 2, y: middle }], {
      stroke: color,
      strokeWidth: 3,
      cap: "round"
    })
    for (let under = behind; under > 0; under--) {
      const by = under * step
      const paint = { fill: color, stroke: ink, strokeWidth: 1, opacity: 1 - under / 4 }
      pen.box({ ...box, x: box.x + by, y: box.y + by }, height / 2, paint)
    }
    pen.box(box, height / 2, { fill: color })
    pen.text({ x: box.x + padding, y: middle + 4 }, text, { ...type, color: ink })
  })
}

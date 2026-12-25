/**
 * A look of our own for a workflow that is too large to read with all its
 * widgets: each node is a tile with its title and the value that tells most of
 * it, and only the sockets that have a link.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Array, Option } from "effect"
import * as Bodies from "./bodies.ts"
import { gistOf } from "./gist.ts"
import type { Measure, Painter, Placed } from "./look.ts"
import { withMarks } from "./marks.ts"
import { drop, ellipsized, type Pen } from "./pen.ts"
import { drawPicture } from "./previews.ts"
import { titleHeight } from "./rows.ts"
import type { Theme } from "../Theme.ts"
import { type Box, type Node, type Picture, type Point, type Slot, WidgetKind } from "../WorkflowView.ts"
import { linkColor } from "./wires.ts"

const type = { title: { size: 14, weight: 700 }, value: { size: 12 } }

// The space around the text of a tile, the strip at its left, and how wide it is at most.
const padding = 10
const strip = 4
const widest = { title: 300, value: 180 }
const narrowest = 60

const heights = { title: 28, both: 44 }

// The space for each link into a tile, or out of it.
const socket = 11

// How wide and how high a picture on a tile is at most.
const frame = { width: 150, height: 150 }

const ring = 4

const pictureOf = ({ collapsed, widgets }: Node): Option.Option<Picture> =>
  collapsed
    ? Option.none()
    : Array.head(Array.flatMap(widgets, ({ kind }) => (WidgetKind.$is("Picture")(kind) ? [kind.picture] : [])))

// How large a picture is on a tile.
const shownAt = ({ height, width }: Picture): Pick<Box, "width" | "height"> => {
  const scale = Math.min(frame.width / width, frame.height / height)
  return { width: width * scale, height: height * scale }
}

// A title is cut only when it is very long: what tells two nodes of one class apart is often its end.
const widthOf = (node: Node, measure: Measure): number => {
  const around = 2 * padding + strip
  const title = Math.min(widest.title, measure(node.title, type.title) + around)
  const value = Option.match(gistOf(node), {
    onNone: () => 0,
    onSome: (words) => Math.min(widest.value, measure(words, type.value) + around)
  })
  const picture = Option.match(pictureOf(node), {
    onNone: () => 0,
    onSome: (each) => shownAt(each).width + 2 * padding
  })
  return Math.ceil(Math.max(narrowest, title, value, picture))
}

// Where the links of one side end: evenly down the tile, and nowhere for a socket without one.
const socketsAt = (slots: ReadonlyArray<Slot>, { height, x, y }: Box): Placed["inputs"] => {
  const linked = Array.filter(slots, (slot) => slot.linked)
  const step = height / Math.max(1, linked.length)
  return Array.map(slots, (slot) =>
    slot.linked ? Option.some({ x, y: y + (linked.indexOf(slot) + 0.5) * step }) : Option.none<Point>()
  )
}

const arrange: Painter["arrange"] = (node, measure) => {
  const { x } = node.position
  const y = node.position.y - titleHeight
  const count = Math.max(
    ...Array.map([node.inputs, node.outputs], (slots) => Array.filter(slots, ({ linked }) => linked).length)
  )
  const isReroute = node.kind === "Reroute"
  const text = Option.isSome(gistOf(node)) ? heights.both : heights.title
  const picture = Option.match(pictureOf(node), { onNone: () => 0, onSome: (each) => shownAt(each).height + padding })
  const box: Box = isReroute
    ? { x, y, width: 24, height: 16 }
    : { x, y, width: widthOf(node, measure), height: Math.max(count * socket, text + picture) }
  const badge = Option.map(
    Option.filter(node.badge, () => !isReroute),
    (words): Box => {
      const wide = measure(words, type.value) + 16
      return { x: x + box.width - wide, y: y - 24, width: wide, height: 20 }
    }
  )
  return withMarks(
    {
      node,
      box,
      inputs: socketsAt(node.inputs, box),
      outputs: socketsAt(node.outputs, { ...box, x: x + box.width }),
      widgets: []
    },
    { badge, failure: ring }
  )
}

const colorsOf: Painter["colorsOf"] = ({ lighten, nodes2 }, node) => {
  const own = (color: Option.Option<string>, or: string) =>
    Option.match(color, { onNone: () => or, onSome: (mine) => Bodies.lighter(mine, lighten) })
  return { header: own(node.color, nodes2.header), body: own(node.background, nodes2.header) }
}

// The type of what a node is for: what it gives, or else what it takes.
const typeOf = ({ inputs, outputs }: Node): string =>
  Option.match(
    Option.orElse(
      Array.findFirst(outputs, ({ linked }) => linked),
      () => Array.findFirst(inputs, ({ linked }) => linked)
    ),
    { onNone: () => "", onSome: (slot) => slot.type }
  )

const drawDots = (pen: Pen, theme: Theme, slots: ReadonlyArray<Slot>, places: Placed["inputs"]): void => {
  for (const [slot, place] of Array.zip(slots, places)) {
    Option.map(place, (at) => pen.circle(at, 4, { fill: linkColor(theme, slot.type) }))
  }
}

const drawNode: Painter["drawNode"] = (pen, theme, { badge, box, inputs, node, outputs }) => {
  const { nodes2 } = theme
  const { body } = colorsOf(theme, node)
  const radius = node.shape === "Box" ? 0 : 8
  pen.group({ opacity: node.mode === "Active" ? 1 : 0.5 }, () => {
    Option.map(Option.all([badge, node.badge]), ([at, text]) => {
      pen.box(at, 6, { fill: nodes2.widget })
      pen.text({ x: at.x + 8, y: at.y + 10 + drop(12) }, text, { size: 12, color: nodes2.icon })
    })
    pen.box({ ...box, y: box.y + 5 }, radius, { fill: nodes2.shadow, effect: "shadow" })
    if (node.failed) {
      pen.box(Geometry.inflate(box, ring), radius + ring, { fill: nodes2.failed })
    }
    pen.group({ clip: box, radius }, () => {
      pen.box(box, 0, { fill: body })
      if (node.kind !== "Reroute") {
        pen.box({ ...box, width: strip }, 0, { fill: linkColor(theme, typeOf(node)) })
      }
      if (node.mode === "Bypassed") {
        pen.box(box, 0, { fill: "#6a246a", opacity: 0.6 })
      }
    })
    pen.box(box, radius, { fill: "none", stroke: nodes2.rule, strokeWidth: 1 })
    if (node.kind !== "Reroute") {
      const room = box.width - 2 * padding - strip
      const left = box.x + padding + strip
      const title = { ...type.title, color: nodes2.value }
      const value = { ...type.value, color: nodes2.text }
      const picture = pictureOf(node)
      const gist = gistOf(node)
      const text = Option.isSome(gist) ? heights.both : heights.title
      const top = box.y + (Option.isSome(picture) ? 0 : (box.height - text) / 2)
      pen.text(
        { x: left, y: top + 14 + drop(14) },
        ellipsized(node.title, room, (part) => pen.width(part, title)),
        title
      )
      Option.map(gist, (words) =>
        pen.text(
          { x: left, y: top + 31 + drop(12) },
          ellipsized(words, room, (part) => pen.width(part, value)),
          value
        )
      )
      Option.map(picture, (each) =>
        drawPicture(pen, each, {
          x: box.x + padding,
          y: top + text,
          width: box.width - 2 * padding,
          height: shownAt(each).height
        })
      )
    }
    drawDots(pen, theme, node.inputs, inputs)
    drawDots(pen, theme, node.outputs, outputs)
  })
}

/** The overview. */
export const painter: Painter = {
  arrange,
  colorsOf,
  drawNode,
  blur: 7,
  // It shows no widget, so a node is as wide as its tile.
  foldedHeight: () => Option.some(0),
  textBox: { line: 0, above: 0, beside: 0 },
  titleWidth: widthOf,
  proseHeight: () => 0
}

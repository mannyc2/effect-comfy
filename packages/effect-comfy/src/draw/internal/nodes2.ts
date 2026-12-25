/**
 * The look ComfyUI calls Nodes 2.0, which its Cloud and desktop app start with
 * and any server's settings can turn on.
 *
 * Sizes, places and rules follow what ComfyUI_frontend 1.61.13 shows in a
 * browser. As in the editor, a node here has its rows where they fit rather
 * than where the classic look puts them: inputs that have a widget are drawn as
 * sockets only when something is linked to them, and a node's advanced inputs
 * are folded away until it is asked for them.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Array, Data, Option } from "effect"
import * as Bodies from "./bodies.ts"
import * as Icons from "./icons.ts"
import { lookup } from "./lists.ts"
import * as Litegraph from "./litegraph.ts"
import { withMarks } from "./marks.ts"
import { type Corners, drop, ellipsized, type Pen } from "./pen.ts"
import { divided, type Height, least, titleHeight } from "./rows.ts"
import { dotColor, drawDot, drawWidget, heightOf, labelType, proseHeight, side } from "./nodes2Widgets.ts"
import type { Measure, Painter, Placed, PlacedWidget } from "./look.ts"
import type { Theme } from "../Theme.ts"
import { type Box, type Node, type Point, type Slot, type Widget, WidgetKind } from "../WorkflowView.ts"

const headerHeight = 28
const footerHeight = 24
const socketHeight = 20
const gap = 4
const above = 4
const below = 12

// How wide the line around a node that failed is.
const ring = 4

// -----------------------------------------------------------------------------
// Rows
// -----------------------------------------------------------------------------

type Row = Data.TaggedEnum<{
  Socket: { readonly input: number }
  Field: { readonly widget: Widget; readonly input: Option.Option<number> }
}>
const Row = Data.taggedEnum<Row>()

// A subgraph's node shows what it was asked to, advanced or not.
const isShown = (
  { unfolded }: Node,
  { advanced, linked, promoted = false }: Pick<Slot, "advanced" | "linked"> & Partial<Pick<Widget, "promoted">>
): boolean => !advanced || linked || unfolded || promoted

// The widgets that are a picture to work on.
const canvases: ReadonlyArray<string> = ["BOUNDING_BOXES", "COMPOSITOR", "IMAGECOMPARE", "IMAGECROP", "PAINTER"]

const hasPicture = ({ widgets }: Node): boolean => Array.some(widgets, ({ kind }) => WidgetKind.$is("Picture")(kind))

// Boxes on a background that is linked have the size of that.
const isCovered = ({ classType, inputs }: Node, { name }: Widget): boolean =>
  classType === "CreateBoundingBoxes" &&
  (name === "width" || name === "height") &&
  Array.some(inputs, (slot) => slot.linked && slot.name === "background")

// What this look keeps out of sight, or puts in the row before: a number's
// "control after generate" is a mark beside its label, and a file's button is part
// of its list. What a link feeds always has a row, for its socket.
const hasRow = (node: Node, widget: Widget): boolean =>
  widget.linked ||
  (isShown(node, widget) &&
    !isCovered(node, widget) &&
    WidgetKind.$match(widget.kind, {
      Control: () => false,
      Rows: () => false,
      Button: () => widget.name !== "upload",
      Text: () => true,
      Picture: () => true,
      Webcam: () => true,
      Player: () => true,
      Model: () => true,
      Camera: () => true,
      Output: () => true,
      Number: () => true,
      Slider: () => true,
      Choice: () => true,
      Toggle: () => true,
      TextBox: () => true,
      Markdown: () => true,
      Color: () => true,
      Palette: () => true,
      Record: () => true,
      Resolution: () => true,
      RowTitle: () => true,
      AddRow: () => true,
      // A picture that was given for the node takes the place of its own.
      Special: ({ type }) => !(Array.contains(canvases, type) && hasPicture(node))
    }))

// The widgets of a node, with those of a group of rows in its place.
const widgetsOf = (node: Node): ReadonlyArray<Widget> =>
  Array.flatMap(node.widgets, (widget) => (WidgetKind.$is("Rows")(widget.kind) ? widget.kind.widgets : [widget]))

// The inputs at the top of a node, across from its outputs.
const plainInputs = (node: Node): ReadonlyArray<number> =>
  Array.getSomes(
    Array.map(node.inputs, (slot, index) =>
      Option.isNone(slot.widget) && Option.isNone(slot.list) && isShown(node, slot) ? Option.some(index) : Option.none()
    )
  )

// Whether a widget keeps its place when a link feeds it. A subgraph's text boxes
// do, with the socket beside them; any other is only a socket then.
const isKept = (node: Node, { kind }: Widget): boolean => node.kind === "Subgraph" && WidgetKind.$is("TextBox")(kind)

// The rows under them: the widgets, a socket in the place of each that is
// linked, and the items of a list that grows, or the list itself when it is
// linked, and what links feed of the widgets that the class hides, before the
// widgets they come before in the class.
const rowsOf = (node: Node): ReadonlyArray<Row> => {
  const inputOf = lookup(
    Array.getSomes(Array.map(node.inputs, (slot, index) => Option.map(slot.widget, (name) => [name, index] as const)))
  )
  const widgets = widgetsOf(node)
  const names = new Set(Array.map(widgets, ({ name }) => name))
  const own = Array.map(
    Array.filter(widgets, (widget) => hasRow(node, widget)),
    (widget): Row => {
      const input = inputOf(widget.name)
      return widget.linked && Option.isSome(input) && !isKept(node, widget)
        ? Row.Socket({ input: input.value })
        : Row.Field({ widget, input })
    }
  )
  const others = Array.getSomes(
    Array.map(node.inputs, (slot, index) =>
      Option.contains(slot.list, "Item") ||
      (slot.linked && (Option.contains(slot.list, "Head") || Option.exists(slot.widget, (name) => !names.has(name))))
        ? Option.some(index)
        : Option.none()
    )
  )
  return Array.reduce(others, own, (rows, input) => {
    const isAfter = Row.$match({
      Socket: (row) => row.input > input,
      Field: (row) => Option.exists(row.input, (index) => index > input)
    })
    const [before, after] = Array.span(rows, (row) => !isAfter(row))
    return [...before, Row.Socket({ input }), ...after]
  })
}

// The input whose socket is beside a row.
const besideRow = (row: Row): Option.Option<number> =>
  Row.$match(row, {
    Socket: ({ input }) => Option.some(input),
    Field: ({ input, widget }) => (widget.linked ? input : Option.none())
  })

const rowHeight = (row: Row, width: number, measure: Measure): Height =>
  Row.$match(row, {
    Socket: () => socketHeight,
    Field: ({ widget }) => heightOf(widget, width, measure)
  })

// The space above a row. Sockets move closer to what they are next to, but for
// the ones at the top of the node.
const spaceAbove = (rows: ReadonlyArray<Row>, index: number): number => {
  const close = (row: Option.Option<Row>) => (Option.exists(row, (each) => Row.$is("Socket")(each)) ? gap / 2 : 0)
  return index === 0 ? gap : gap - close(Array.get(rows, index - 1)) - close(Array.get(rows, index))
}

const hasAdvanced = (node: Node): boolean =>
  Array.some(widgetsOf(node), ({ advanced }) => advanced) || Array.some(node.inputs, ({ advanced }) => advanced)

// Some words with an icon after them.
interface Caption {
  readonly text: string
  readonly icon: Icons.Icon
}

// What a node that does not run says in its title bar.
const badgeOf = ({ mode }: Node): Option.Option<Caption> =>
  mode === "Muted"
    ? Option.some({ text: "Muted", icon: Icons.blocked })
    : mode === "Bypassed"
      ? Option.some({ text: "Bypassed", icon: Icons.over })
      : Option.none()

// What is under a node, and `short` for when that has to share its place.
interface Tab extends Caption {
  readonly short: string
}

const tabOf = (node: Node): Option.Option<Tab> =>
  node.kind === "Subgraph"
    ? Option.some({ text: "Enter subgraph", short: "Enter", icon: Icons.nodes })
    : node.unfolded
      ? Option.some({ text: "Hide advanced inputs", short: "Hide advanced", icon: Icons.chevronUp })
      : hasAdvanced(node) && !node.collapsed
        ? Option.some({ text: "Show advanced inputs", short: "Show advanced", icon: Icons.sliders })
        : Option.none()

const failure: Caption = { text: "Error", icon: Icons.info }

// How high what is under a node is.
const footerOf = (node: Node): number => (node.failed || Option.isSome(tabOf(node)) ? footerHeight : 0)

// What a pin takes of a title bar, with the space before it.
const pinWidth = (node: Node): number => (node.pinned ? 20 : 0)

// What the badge of a node that does not run takes of it.
const badgeWidth = (node: Node, measure: Measure): number =>
  Option.match(badgeOf(node), { onNone: () => 0, onSome: ({ text }) => measure(text, { size: 12 }) + 30 })

// What a node needs for its title bar and what is under it when it is collapsed:
// 140 at least for one that failed or is unfolded, and 225 at most for any other.
const collapsedWidth = (node: Node, measure: Measure): number => {
  const title = measure(node.title, { size: 12 }) + badgeWidth(node, measure) + pinWidth(node) + 60
  const tab = (text: string) => measure(text, { size: 12 }) + 40
  const tabs = Option.match(tabOf(node), {
    onNone: () => (node.failed ? tab(failure.text) - ring * 2 : 0),
    onSome: ({ short, text }) => (node.failed ? tab(failure.text) + tab(short) - ring * 4 : tab(text))
  })
  const width = Math.max(title, tabs)
  return node.failed || node.unfolded ? Math.max(140, width) : Math.min(225, width)
}

const place = (node: Node, measure: Measure): Omit<Placed, "badge" | "reach"> => {
  const { x } = node.position
  const y = node.position.y - titleHeight
  if (node.kind === "Reroute") {
    const size = Option.getOrElse(node.size, () => ({ x: 75, y: 26 }))
    return {
      node,
      box: { x, y, width: size.x, height: size.y + titleHeight },
      inputs: Array.map(node.inputs, () => Option.some({ x, y: y + 10 })),
      outputs: Array.map(node.outputs, () => Option.some({ x: x + size.x, y: y + 10 })),
      widgets: []
    }
  }
  if (node.collapsed) {
    const width = collapsedWidth(node, measure)
    const middle = y + headerHeight / 2
    return {
      node,
      box: { x, y, width, height: headerHeight + footerOf(node) },
      inputs: Array.map(node.inputs, () => Option.some({ x, y: middle })),
      outputs: Array.map(node.outputs, () => Option.some({ x: x + width, y: middle })),
      widgets: []
    }
  }
  const { x: width, y: body } = Litegraph.sizeOf(node, measure)
  const plain = plainInputs(node)
  const rows = rowsOf(node)
  const heights = Array.map(rows, (row) => rowHeight(row, width - 2 * side, measure))
  const spaces = Array.map(rows, (_, index) => spaceAbove(rows, index))
  const top = headerHeight + above + Math.max(plain.length, node.outputs.length) * socketHeight
  const fixed = top + Array.reduce(spaces, 0, (sum, each) => sum + each) + below + footerOf(node)
  const height = Math.max(body + titleHeight, fixed + least(heights))
  const [, placed] = Array.mapAccum(
    Array.zip(Array.zip(rows, spaces), divided(heights, height - fixed)),
    y + top,
    (
      at,
      [[row, space], tall]
    ): readonly [number, { readonly row: Row; readonly y: number; readonly height: number }] => [
      at + space + tall,
      { row, y: at + space, height: tall }
    ]
  )
  const slotY = (row: number) => y + headerHeight + above + (row + 0.5) * socketHeight
  const rowOf = lookup(Array.map(plain, (index, row) => [index, row] as const))
  const inRows = lookup(
    Array.getSomes(
      Array.map(placed, ({ height: tall, row, y: at }) =>
        Option.map(besideRow(row), (index) => [index, { x, y: at + tall / 2 }] as const)
      )
    )
  )
  return {
    node,
    box: { x, y, width, height },
    inputs: Array.map(node.inputs, (_, index) =>
      Option.orElse(
        Option.map(rowOf(index), (row): Point => ({ x, y: slotY(row) })),
        () => inRows(index)
      )
    ),
    outputs: Array.map(node.outputs, (_, row) => Option.some({ x: x + width, y: slotY(row) })),
    widgets: Array.flatMap(placed, ({ height: tall, row, y: at }): ReadonlyArray<PlacedWidget> =>
      Row.$is("Field")(row) ? [{ widget: row.widget, box: { x, y: at, width, height: tall } }] : []
    )
  }
}

const arrange: Painter["arrange"] = (node, measure) => {
  const placed = place(node, measure)
  const { width, x, y } = placed.box
  // A Reroute has none.
  const badge = Option.map(
    Option.filter(node.badge, () => node.kind !== "Reroute"),
    (text): Box => {
      const wide = measure(text, { size: 12 }) + 16
      return { x: x + width - wide, y: y - 24 - (node.failed ? ring : 0), width: wide, height: 20 }
    }
  )
  return withMarks(placed, { badge, failure: ring })
}

// -----------------------------------------------------------------------------
// Drawing
// -----------------------------------------------------------------------------

const drawSockets = (
  pen: Pen,
  theme: Theme,
  { inputs, node, outputs, widgets }: Placed,
  draw: "Labels" | "Dots"
): void => {
  const type = labelType(theme)
  // A box has its own label.
  const named = new Set(Array.map(widgets, ({ widget }) => widget.name))
  const isBeside = (slot: Slot) => Option.exists(slot.widget, (name) => named.has(name))
  const each = (slots: ReadonlyArray<Slot>, places: Placed["inputs"], shift: number, anchor: "start" | "end") => {
    for (const [index, slot] of slots.entries()) {
      Option.map(Option.flatten(Array.get(places, index)), (at) => {
        if (draw === "Dots") {
          drawDot(pen, theme, slot, at)
        } else if (!isBeside(slot)) {
          pen.text({ x: at.x + shift, y: at.y + drop(12) }, slot.label, type, anchor)
        }
      })
    }
  }
  each(node.inputs, inputs, side, "start")
  each(node.outputs, outputs, -side, "end")
}

// The line around an advanced input that is shown: around its row, or around the
// switch of a toggle.
const drawRing = (pen: Pen, { nodes2 }: Theme, { box, widget }: PlacedWidget): void => {
  const isSwitch = WidgetKind.$is("Toggle")(widget.kind) && Option.isNone(widget.kind.labels)
  const right = box.x + box.width - side
  const around: Box = isSwitch
    ? { x: right - 42, y: box.y - 2, width: 44, height: 28 }
    : { x: box.x + side, y: box.y, width: box.width - 2 * side, height: box.height }
  pen.box(
    { x: around.x - 0.5, y: around.y - 0.5, width: around.width + 1, height: around.height + 1 },
    isSwitch ? 14.5 : 6.5,
    { fill: "none", stroke: nodes2.accent, strokeWidth: 1 }
  )
}

// A badge that ends at `right`.
const drawBadge = (pen: Pen, theme: Theme, { x: right, y }: Point, fill: string, { icon, text }: Caption): void => {
  const type = labelType(theme)
  const wide = pen.width(text, type) + 26
  const x = right - wide
  pen.box({ x, y: y + 4, width: wide, height: 20 }, 4, { fill })
  pen.text({ x: x + 4, y: y + headerHeight / 2 + drop(12) }, text, type)
  Icons.draw(pen, icon, { x: x + wide - 18, y: y + 7 }, { color: theme.nodes2.text, size: 14 })
}

// Some words and their icon in the middle of a place so wide, cut when they do
// not fit.
const drawCaption = (pen: Pen, { icon, text }: Caption, at: Point, width: number, color: string): void => {
  const type = { size: 12, color }
  const room = width - 24
  const shown = ellipsized(text, room, (part) => pen.width(part, type))
  const wide = shown === text ? pen.width(text, type) : room
  const start = at.x + (width - wide - 24) / 2
  pen.text({ x: start, y: at.y + drop(12) }, shown, type)
  Icons.draw(pen, icon, { x: start + wide + 8, y: at.y - 8 }, { color })
}

// The shadow under a box: a blurred box of its own, which takes a PNG half as
// long as a shadow that is made from the box above it.
const drawShadow = (pen: Pen, { nodes2 }: Theme, box: Box, radius: number | Corners): void =>
  pen.box({ ...box, y: box.y + 9 }, radius, { fill: nodes2.shadow, effect: "shadow" })

const cornersOf = ({ shape }: Node, radius: number): number | Corners =>
  shape === "Round" ? radius : shape === "Box" ? 0 : [radius, 0, radius, 0]

// The bottom right corner and the left one.
const bottomOf = ({ shape }: Node, radius: number): readonly [right: number, left: number] => [
  shape === "Box" ? 0 : radius,
  shape === "Round" ? radius : 0
]

// The frame of a node that failed: a line around it, and under it a tab that
// says so, beside the one it has otherwise. A Reroute has only the line.
const drawFailed = (pen: Pen, theme: Theme, node: Node, frame: Box, header: string): void => {
  const { failed, radius } = theme.nodes2
  const around = Geometry.inflate(frame, ring)
  const corners = cornersOf(node, radius + ring)
  if (node.kind === "Reroute") {
    drawShadow(pen, theme, around, corners)
  } else {
    // Both tabs begin behind the frame, and the other one behind this.
    const tab = { x: around.x, y: frame.y + frame.height - 20, height: 20 + footerHeight + ring }
    const half = around.width / 2
    const other = Option.isSome(tabOf(node))
    drawShadow(pen, theme, { ...around, height: tab.y + tab.height - around.y }, corners)
    const [right, left] = bottomOf(node, radius)
    if (other) {
      pen.box({ ...tab, x: tab.x + half - 20, width: half + 20 }, [0, 0, right, 0], { fill: header })
    }
    pen.box({ ...tab, width: other ? half : 2 * half }, [0, 0, right, left], { fill: failed })
  }
  pen.box(around, corners, { fill: failed })
  pen.box(frame, cornersOf(node, radius), { fill: header })
}

const drawTabs = (pen: Pen, { nodes2 }: Theme, { box, node }: Placed): void => {
  const tab = tabOf(node)
  const { height, width, x } = box
  const bottom = box.y + height
  if (!node.failed) {
    Option.map(tab, (each) => drawCaption(pen, each, { x: x + 8, y: bottom - 12 }, width - 16, nodes2.text))
    return
  }
  const y = bottom - 8
  const half = width / 2
  drawCaption(
    pen,
    failure,
    { x: x + ring, y },
    Option.match(tab, { onNone: () => width - 2 * ring, onSome: () => half - 3 * ring }),
    "#ffffff"
  )
  Option.map(tab, ({ icon, short }) =>
    drawCaption(pen, { icon, text: short }, { x: x + half, y }, half - ring, nodes2.text)
  )
}

// A light theme lightens the colors a node has of its own.
const colorsOf: Painter["colorsOf"] = ({ lighten, nodes2 }, node) => {
  const own = (color: Option.Option<string>, or: string) =>
    Option.match(color, { onNone: () => or, onSome: (mine) => Bodies.lighter(mine, lighten) })
  return { header: own(node.color, nodes2.header), body: own(node.background, nodes2.body) }
}

const drawNode = (pen: Pen, theme: Theme, placed: Placed): void => {
  const { badge, box, inputs, node, outputs, widgets } = placed
  const { nodes2 } = theme
  const { height, width, x, y } = box
  const { body, header } = colorsOf(theme, node)
  const corners = cornersOf(node, nodes2.radius)
  const isReroute = node.kind === "Reroute"
  const frame: Box = { ...box, height: height - (isReroute ? 0 : footerOf(node)) }
  const drawFrame = () => {
    if (node.failed) {
      return drawFailed(pen, theme, node, frame, header)
    }
    drawShadow(pen, theme, box, corners)
    pen.box(box, corners, { fill: header })
  }
  // Over the labels and what is under the node, but under the widgets.
  const drawOver = () => {
    if (node.mode === "Bypassed") {
      pen.box(box, corners, { fill: "#6a246a", opacity: 0.6 })
    }
  }
  const strength = node.mode === "Active" ? 1 : 0.5
  if (isReroute) {
    return pen.group({ opacity: strength }, () => {
      drawFrame()
      drawSockets(pen, theme, placed, "Labels")
      drawOver()
      drawSockets(pen, theme, placed, "Dots")
    })
  }
  const state = badgeOf(node)
  const type = labelType(theme)
  pen.group({ opacity: strength }, () => {
    Option.map(Option.all([badge, node.badge]), ([at, text]) => {
      drawShadow(pen, theme, at, 6)
      pen.box(at, 6, { fill: nodes2.widget })
      pen.text({ x: at.x + 8, y: at.y + 10 + drop(12) }, text, { size: 12, color: nodes2.icon })
    })
    drawFrame()
    if (!node.collapsed) {
      const floor = { x, y: y + headerHeight, width, height: frame.height - headerHeight }
      pen.box(floor, [0, 0, ...bottomOf(node, nodes2.radius)], { fill: body })
      drawSockets(pen, theme, placed, "Labels")
    }
    drawTabs(pen, theme, placed)
    drawOver()
    Icons.draw(
      pen,
      node.collapsed ? Icons.chevronRight : Icons.chevronDown,
      { x: x + 8, y: y + 6 },
      { color: nodes2.text }
    )
    const end = width - (node.collapsed ? 28 : 8) - pinWidth(node)
    if (node.pinned) {
      Icons.drawPin(pen, { x: x + end + 4, y: y + 6 })
    }
    const room = end - 32 - Option.match(state, { onNone: () => 0, onSome: ({ text }) => pen.width(text, type) + 30 })
    pen.text(
      { x: x + 32, y: y + headerHeight / 2 + drop(12) },
      ellipsized(node.title, room, (text) => pen.width(text, type)),
      type
    )
    Option.map(state, (each) => drawBadge(pen, theme, { x: x + end, y }, body, each))
    if (node.collapsed) {
      for (const at of Array.getSomes([Option.flatten(Array.head(inputs)), Option.flatten(Array.head(outputs))])) {
        pen.box({ x: at.x - 4, y: at.y - 10, width: 8, height: 20 }, 4, { fill: dotColor })
      }
      return
    }
    for (const placedWidget of widgets) {
      drawWidget(pen, theme, placedWidget)
      if (placedWidget.widget.advanced) {
        drawRing(pen, theme, placedWidget)
      }
    }
    drawSockets(pen, theme, placed, "Dots")
  })
}

/** The Nodes 2.0 look. */
export const painter: Painter = {
  arrange,
  colorsOf,
  drawNode: (pen, theme, placed) => drawNode(pen, theme, placed),
  blur: 7,
  foldedHeight: (node, widget) =>
    hasRow(node, widget) && (!widget.linked || isKept(node, widget)) ? Option.none() : Option.some(0),
  textBox: { line: 15, above: 34, beside: 52 },
  titleWidth: (node, measure) =>
    Math.ceil(measure(node.title, { size: 12 }) + badgeWidth(node, measure) + pinWidth(node) + 40),
  proseHeight: (pen, theme, text, size) => proseHeight(pen, theme, text, size)
}

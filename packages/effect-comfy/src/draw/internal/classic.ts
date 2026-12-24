/**
 * ComfyUI's classic look: nodes as its editor has drawn them on a canvas from
 * the start, and still does by default on a server of your own.
 *
 * Sizes, places and colors follow LiteGraph as ComfyUI_frontend 1.61.13 has
 * it (MIT, Copyright 2013 Javi Agenjo), so a node is where it is in the editor
 * and as large.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Array, Option, Predicate } from "effect"
import * as Fonts from "../Fonts.ts"
import * as Bodies from "./bodies.ts"
import * as Editors from "./editors.ts"
import * as Icons from "./icons.ts"
import { lookup } from "./lists.ts"
import * as Litegraph from "./litegraph.ts"
import { withMarks } from "./marks.ts"
import { type Corners, ellipsized, fitting, type Pen, type Type, wrapped } from "./pen.ts"
import * as Previews from "./previews.ts"
import * as Prose from "./prose.ts"
import { divided, gap, rowHeight, titleHeight, widgetHeight } from "./rows.ts"
import { drawSlices, typesOf } from "./slices.ts"
import { colorOf } from "./wires.ts"
import type { Measure, Painter, Placed, PlacedWidget } from "./look.ts"
import type { Theme } from "../Theme.ts"
import { type Box, type Node, type Point, type Slot, type Widget, WidgetKind } from "../WorkflowView.ts"

const margin = 15

const titleType = { size: 14 }

// What a title has of a title bar. The button that enters a subgraph takes 18,
// and the editor counts 20 of the space for the title bar's ends as free then.
const titleRoom = ({ kind }: Node, width: number): number => width - 2 * titleHeight + (kind === "Subgraph" ? 2 : 0)
const textType = { size: 12 }

// Every link of a collapsed node ends in the middle of its side.
const allAt = (slots: ReadonlyArray<Slot>, place: Point): ReadonlyArray<Option.Option<Point>> => {
  const isLinked = Array.some(slots, (slot) => slot.linked)
  return Array.map(slots, () => (isLinked ? Option.some(place) : Option.none()))
}

const place = (node: Node, measure: Measure): Omit<Placed, "badge" | "reach"> => {
  const { x, y } = node.position
  const rows = Litegraph.socketRows(node)
  if (node.kind === "Reroute") {
    const size = Option.getOrElse(node.size, () => ({ x: 75, y: 26 }))
    return {
      node,
      box: { x, y, width: size.x, height: size.y },
      inputs: Array.map(node.inputs, () => Option.some({ x: x + 10, y: y + 14 })),
      outputs: Array.map(node.outputs, () => Option.some({ x: x + size.x - 9, y: y + 14 })),
      widgets: []
    }
  }
  const slotRows = Math.max(rows.length, node.outputs.length)
  const size = Litegraph.sizeOf(node, measure)
  if (node.collapsed) {
    const width = Math.min(size.x, measure(node.title, textType) + 2 * titleHeight)
    return {
      node,
      box: { x, y: y - titleHeight, width, height: titleHeight },
      inputs: allAt(node.inputs, { x, y: y - titleHeight / 2 }),
      outputs: allAt(node.outputs, { x: x + width, y: y - titleHeight / 2 }),
      widgets: []
    }
  }
  const start = (slotRows > 0 ? slotRows * rowHeight + gap : 0) + 2
  const heights = divided(
    Array.map(node.widgets, (widget) => Litegraph.heightOf(widget, size.x)),
    size.y - start
  )
  const [bottom, widgets] = Array.mapAccum(
    Array.zip(node.widgets, heights),
    start,
    (top, [widget, height]): readonly [number, PlacedWidget] => [
      top + height,
      { widget, box: { x, y: y + top, width: size.x, height } }
    ]
  )
  const height = Math.max(size.y, Array.isReadonlyArrayNonEmpty(widgets) ? bottom : 0)
  // A link to a field in a group of rows ends at the group. The editor puts it
  // on top of the node's first input.
  const widgetAt = lookup(
    Array.flatMap(widgets, ({ box, widget: { kind, name } }) => {
      const at: Point = { x: x + 10, y: box.y + 10 }
      const fields = WidgetKind.$is("Rows")(kind) ? Array.map(kind.widgets, (field) => field.name) : []
      return Array.map([name, ...fields], (each) => [each, at] as const)
    })
  )
  const rowOf = lookup(Array.map(rows, (index, row) => [index, row] as const))
  const slotY = (row: number) => y + (row + 0.7) * rowHeight
  return {
    node,
    box: { x, y: y - titleHeight, width: size.x, height: height + titleHeight },
    inputs: Array.map(node.inputs, (slot, index) =>
      Option.orElse(
        Option.map(rowOf(index), (row): Point => ({ x: x + 10, y: slotY(row) })),
        // The editor shows the socket of a widget only when a link feeds it.
        () => (slot.linked ? Option.flatMap(slot.widget, (name) => widgetAt(name)) : Option.none())
      )
    ),
    outputs: Array.map(node.outputs, (_, row) => Option.some({ x: x + size.x - 9, y: slotY(row) })),
    widgets
  }
}

// How far from a node that failed the middle of a line around it is, and how
// wide that line is.
const failure = { apart: 12, width: 10 }

const arrange: Painter["arrange"] = (node, measure) => {
  const placed = place(node, measure)
  const { width, x } = placed.box
  // As far over a Reroute as over a node that has a title bar.
  const badge = Option.map(node.badge, (text): Box => {
    const wide = measure(text, textType) + 12
    return { x: x + width - 2 - wide, y: node.position.y - titleHeight - 22, width: wide, height: 20 }
  })
  return withMarks(placed, { badge, failure: failure.apart + failure.width / 2 })
}

// -----------------------------------------------------------------------------
// Drawing
// -----------------------------------------------------------------------------

// The color a type of socket has, or else the editor's green for one that is
// linked and grey for one that is not.
const slotColor = (theme: Theme, slot: Slot, type: string): string =>
  Option.getOrElse(colorOf(theme, type), () => plainColor(slot))

const plainColor = ({ linked }: Slot): string => (linked ? "#77ff77" : "#777788")

const drawSlot = (pen: Pen, theme: Theme, slot: Slot, at: Point, edge: string | undefined): void => {
  const types = typesOf(slot.type)
  // Only a round one has the colors of all its types; any other has none of them.
  const fill = types.length > 1 ? plainColor(slot) : slotColor(theme, slot, slot.type)
  const paint = edge === undefined ? { fill } : { fill, stroke: edge, strokeWidth: 1 }
  if (types.length > 1 && (slot.shape === "Circle" || slot.shape === "Ring")) {
    const colors = Array.map(types, (type) => slotColor(theme, slot, type))
    drawSlices(pen, at, colors, { inner: slot.shape === "Ring" ? 1.5 : 0, outer: 4, divider: 0.5 })
    return edge === undefined ? undefined : pen.circle(at, 4, { fill: "none", stroke: edge, strokeWidth: 1 })
  }
  switch (slot.shape) {
    case "Circle":
      return pen.circle(at, 4, paint)
    case "Ring":
      pen.circle(at, 2.75, { stroke: fill, strokeWidth: 2.5, fill: "none" })
      return edge === undefined ? undefined : pen.circle(at, 4, { fill: "none", stroke: edge, strokeWidth: 1 })
    case "Grid": {
      for (const row of [-1, 0, 1]) {
        for (const column of [-1, 0, 1]) {
          pen.box({ x: at.x + column * 3 - 1, y: at.y + row * 3 - 1, width: 2, height: 2 }, 0, { fill })
        }
      }
      return
    }
    case "Box":
      return pen.box({ x: at.x - 6, y: at.y - 5, width: 14, height: 10 }, 0, paint)
    case "Arrow":
      return pen.polygon(
        [
          { x: at.x + 8, y: at.y + 0.5 },
          { x: at.x - 4, y: at.y + 6.5 },
          { x: at.x - 4, y: at.y - 5.5 }
        ],
        paint
      )
  }
}

// Text in an area that ends at `right`: whole and set against `side`, or else
// cut, with a narrow ellipsis at the end of the area.
const drawInArea = (
  pen: Pen,
  text: string,
  type: Type,
  area: { readonly left: number; readonly width: number; readonly baseline: number },
  side: "start" | "end"
): void => {
  const width = (each: string) => pen.width(each, type)
  const right = area.left + area.width
  if (width(text) <= area.width) {
    pen.text({ x: side === "start" ? area.left : right, y: area.baseline }, text, type, side)
    return
  }
  const dots = width("\u{2026}") * 0.75
  if (dots > area.width) {
    return
  }
  pen.text(
    { x: area.left, y: area.baseline },
    fitting(text, area.width, (each) => width(each), dots),
    type
  )
  pen.text({ x: right, y: area.baseline }, "\u{2026}", { ...type, size: type.size * 0.75 }, "end")
}

const drawArrows = (pen: Pen, theme: Theme, box: Box, down: boolean, up: boolean): void => {
  const { height, width, x, y } = box
  const arrow = (tip: number, inner: number, active: boolean) =>
    pen.polygon(
      [
        { x: inner, y: y + 5 },
        { x: tip, y: y + height / 2 },
        { x: inner, y: y + height - 5 }
      ],
      { fill: active ? theme.classic.value : theme.classic.disabled }
    )
  arrow(x + margin + 6, x + margin + 16, down)
  arrow(x + width - margin - 6, x + width - margin - 16, up)
}

const drawPill = (pen: Pen, { classic }: Theme, { height, width, x, y }: Box, edge = classic.outline): void =>
  pen.box({ x: x + margin, y, width: width - 2 * margin, height }, height / 2, {
    fill: classic.widget,
    stroke: edge,
    strokeWidth: 1
  })

// A label at the left and a value at the right. When both do not fit, the
// label is cut first.
const drawPair = (
  pen: Pen,
  theme: Theme,
  box: Box,
  [label, value]: readonly [label: string, value: string],
  padding: { readonly left: number; readonly right: number }
): void => {
  const labelType: Type = { ...textType, color: theme.classic.label }
  const valueType: Type = { ...textType, color: theme.classic.value }
  const left = box.x + 2 * margin + padding.left
  const total = box.width - 4 * margin - padding.left - padding.right
  const baseline = box.y + box.height * 0.7
  const labelWidth = pen.width(label, labelType)
  const valueWidth = pen.width(value, valueType)
  if (labelWidth + 5 + valueWidth <= total) {
    pen.text({ x: left, y: baseline }, label, labelType)
    pen.text({ x: left + total, y: baseline }, value, valueType, "end")
    return
  }
  const shown = Math.min(valueWidth, total)
  drawInArea(pen, label, labelType, { left, width: Math.max(total - 5 - shown, 0), baseline }, "start")
  drawInArea(pen, value, valueType, { left: left + total - shown, width: shown, baseline }, "end")
}

// A number as the canvas writes it.
const written = (value: number | string, places: number): string =>
  Predicate.isNumber(value) ? value.toFixed(places) : value

// Whether the editor shows a widget as an element over the canvas, which does
// not fade with its node: all that can grow are, but for a picture.
const isElement = (kind: WidgetKind): boolean =>
  Litegraph.isGrowing(kind) && (!WidgetKind.$is("Picture")(kind) || kind.video)

// Such an element keeps this far from the edges of its row.
const inset = ({ height, width, x, y }: Box): Box => ({
  x: x + 10,
  y: y + 10,
  width: width - 20,
  height: Math.max(0, height - 20)
})

// What sets how a widget changes after each run.
const isControl = ({ kind, name }: Widget): boolean => WidgetKind.$is("Control")(kind) || name === "control_filter_list"

// Room beside the arrows of a widget.
const arrows = { left: 5, right: 20 }

// The controls of a widget that a link feeds have nothing to do.
const drawIdle = (pen: Pen, theme: Theme, { box, widget: { kind, label } }: PlacedWidget): void => {
  const row: Box = { ...box, height: widgetHeight }
  pen.faded(0.5, () => {
    drawPill(pen, theme, row, "none")
    drawPair(pen, theme, row, [label, ""], WidgetKind.$is("Control")(kind) ? arrows : { left: 0, right: 0 })
  })
}

const drawWidget = (pen: Pen, theme: Theme, { box: area, widget }: PlacedWidget): void => {
  const box: Box = { ...area, height: widgetHeight }
  const { label } = widget
  const { classic } = theme
  const baseline = box.y + 14
  const center = box.x + box.width / 2
  // The editor keeps a widget's place when a link feeds it, and shows only
  // what it is called.
  if (widget.linked) {
    if (!Litegraph.isGrowing(widget.kind)) {
      pen.group({ opacity: 0.5 }, () =>
        pen.text({ x: box.x + 2 * margin + 5, y: baseline }, label, { ...textType, color: classic.label })
      )
    }
    return
  }
  WidgetKind.$match(widget.kind, {
    Number: ({ highest, lowest, places, value }) => {
      drawPill(pen, theme, box)
      drawArrows(pen, theme, box, !lowest, !highest)
      drawPair(pen, theme, box, [label, written(value, places)], arrows)
    },
    Choice: ({ first, last, text }) => {
      drawPill(pen, theme, box)
      drawArrows(pen, theme, box, !first, !last)
      drawPair(pen, theme, box, [label, text], arrows)
    },
    Control: ({ mode }) => {
      drawPill(pen, theme, box)
      drawArrows(pen, theme, box, mode !== "fixed", mode !== "randomize")
      drawPair(pen, theme, box, [label, mode], arrows)
    },
    Text: ({ text }) => {
      drawPill(pen, theme, box)
      drawPair(pen, theme, box, [label, text], { left: 0, right: 0 })
    },
    Slider: ({ places, share, value }) => {
      const bar = { x: box.x + margin, y: box.y, width: box.width - 2 * margin, height: box.height }
      pen.box(bar, 0, { fill: classic.widget })
      pen.box({ ...bar, width: bar.width * share }, 0, { fill: "#667788" })
      pen.box(bar, 0, { fill: "none", stroke: classic.outline, strokeWidth: 1 })
      const text = `${label}  ${written(value, places)}`
      pen.text({ x: center, y: baseline }, text, { ...textType, color: classic.value }, "middle")
    },
    Toggle: ({ labels, on }) => {
      const text = Option.match(labels, { onNone: () => `${on}`, onSome: (named) => (on ? named.on : named.off) })
      drawPill(pen, theme, box)
      pen.circle({ x: box.x + box.width - 2 * margin, y: box.y + box.height / 2 }, box.height * 0.36, {
        fill: on ? "#8899aa" : "#333333"
      })
      pen.text({ x: box.x + 2 * margin, y: baseline }, label, { ...textType, color: classic.label })
      pen.text(
        { x: box.x + box.width - 40, y: baseline },
        text,
        { ...textType, color: on ? classic.value : classic.label },
        "end"
      )
    },
    Color: ({ color }) => {
      drawPill(pen, theme, box)
      const swatch = box.x + box.width - margin - 50
      pen.box({ x: swatch, y: box.y + 3, width: 40, height: 14 }, 7, { fill: color })
      pen.text({ x: box.x + 2 * margin + 5, y: baseline }, label, { ...textType, color: classic.label })
      pen.text({ x: swatch - 8, y: baseline }, color, { ...textType, color: classic.value }, "end")
    },
    Button: () => drawButton(pen, theme, box, label),
    Rows: () => drawNotice(pen, theme, box, label),
    Palette: () => drawNotice(pen, theme, box, "Colors"),
    Special: ({ type }) => {
      const { name } = Editors.editorOf(type, label)
      if (name !== "") {
        drawNotice(pen, theme, box, name)
      }
    },
    RowTitle: () => {},
    AddRow: () => {},
    Resolution: () => {},
    Record: () => drawButton(pen, theme, box, "Start Recording"),
    TextBox: ({ placeholder, text }) => {
      const inner = inset(area)
      const type: Type = { size: 10, family: Fonts.mono, color: classic.inputText }
      const line = 11
      pen.box(inner, 0, { fill: classic.input })
      // An empty one says what it is for.
      pen.group({ clip: inner, opacity: text === "" ? 0.5 : 1 }, () =>
        pen.lines(
          { x: inner.x + 2, y: inner.y + 11 },
          wrapped(
            text === "" ? placeholder : text,
            inner.width - 4,
            (each) => pen.width(each, type),
            Math.ceil(inner.height / line)
          ),
          type,
          line
        )
      )
    },
    Markdown: ({ text }) => {
      const inner = inset(area)
      Prose.draw(pen, text, inner, sheet(theme))
    },
    Picture: ({ picture }) => {
      const shown = Previews.drawPicture(pen, picture, { ...area, height: area.height - 15 })
      const under = { x: center, y: shown.y + shown.height + 9.6 }
      pen.text(under, Previews.sizeText(picture), { size: 10, color: classic.text }, "middle")
    },
    Webcam: () => Previews.drawWebcam(pen, inset(area)),
    Player: ({ plays }) => {
      if (plays !== "Nothing") {
        const inner = inset(area)
        const height = Math.min(54, inner.height)
        drawPlayer(pen, theme, { ...inner, y: inner.y + inner.height - height, height })
      }
    },
    Model: (stage) => Previews.drawStage(pen, theme, inset(area), stage),
    Camera: () => Previews.drawCamera(pen, theme, inset(area)),
    Output: () => pen.box(inset(area), 6, { fill: theme.nodes2.widget, opacity: 0.5 })
  })
}

const drawBoxed = (pen: Pen, { classic }: Theme, box: Box, text: string, type: Omit<Type, "color">): void => {
  pen.box({ x: box.x + margin, y: box.y, width: box.width - 2 * margin, height: box.height }, 0, {
    fill: classic.widget,
    stroke: classic.outline,
    strokeWidth: 1
  })
  pen.text({ x: box.x + box.width / 2, y: box.y + 14 }, text, { ...type, color: classic.value }, "middle")
}

const drawButton = (pen: Pen, theme: Theme, box: Box, label: string): void =>
  drawBoxed(pen, theme, box, label, textType)

// What the editor says in place of a widget that only Nodes 2.0 can draw.
const drawNotice = (pen: Pen, theme: Theme, box: Box, name: string): void =>
  drawBoxed(pen, theme, box, `${name}: Node 2.0 only`, { size: 11, family: Fonts.mono })

// Chrome's own controls for a sound, with nothing played yet.
const drawPlayer = (pen: Pen, theme: Theme, box: Box): void => {
  const isLight = theme.light
  const ink = isLight ? "#000000" : "#ffffff"
  const middle = box.y + box.height / 2
  const right = box.x + box.width
  const type: Type = { size: 14, color: ink }
  // How long the sound is gives way to the track.
  const isShort = right - 90 <= box.x + 139
  const time = isShort ? "0:00" : "0:00 / 0:00"
  const from = box.x + (isShort ? 94 : 139)
  pen.box(box, box.height / 2, { fill: isLight ? "#f1f3f4" : "#3a3a3a" })
  pen.group({ opacity: 0.87 }, () => pen.text({ x: box.x + 48, y: middle + 4 }, time, type))
  const speaker = right - 65.5
  pen.group({ opacity: 0.3 }, () => {
    pen.polygon(
      [
        { x: box.x + 22.5, y: middle - 6 },
        { x: box.x + 31.7, y: middle },
        { x: box.x + 22.5, y: middle + 6 }
      ],
      { fill: ink }
    )
    pen.polygon(
      [
        { x: speaker, y: middle - 2.5 },
        { x: speaker + 3.5, y: middle - 2.5 },
        { x: speaker + 7.5, y: middle - 6.5 },
        { x: speaker + 7.5, y: middle + 6.5 },
        { x: speaker + 3.5, y: middle + 2.5 },
        { x: speaker, y: middle + 2.5 }
      ],
      { fill: ink }
    )
    // Both waves go round the cone's edge, and stop before they reach it.
    const edge = speaker + 7.5
    pen.polygon(
      [
        { x: edge + 1.7, y: middle - 3.3 },
        { x: edge + 3.2, y: middle - 2 },
        { x: edge + 3.8, y: middle },
        { x: edge + 3.2, y: middle + 2 },
        { x: edge + 1.7, y: middle + 3.3 }
      ],
      { fill: ink }
    )
    pen.arc({ x: edge, y: middle }, 6.7, -1.31, 1.31, { stroke: ink, strokeWidth: 1.7 })
  })
  // A node with a widget is wide enough for some of it.
  pen.box({ x: from, y: middle - 2, width: right - 90 - from, height: 4 }, 2, { fill: ink, opacity: 0.2 })
  for (const dy of [-5, 0, 5]) {
    pen.circle({ x: right - 26, y: middle + dy }, 1.7, { fill: ink })
  }
}

// How the editor sets Markdown in this look.
const sheet = ({ classic, nodes2 }: Theme): Prose.Sheet => ({
  size: 10,
  line: 12,
  color: nodes2.value,
  dialect: { github: false, pictures: false, blends: false, link: classic.markdownLink, code: nodes2.value },
  headings: [
    [20, 24],
    [15, 19],
    [11.7, 14],
    [10, 12],
    [8.3, 10],
    [6.7, 8]
  ],
  paragraph: { above: 10, below: 10 },
  code: { fill: "none", padding: 0, taller: 1 },
  list: { indent: 40, nested: 40, margin: 10, between: 0 },
  trims: true,
  fence: { margin: 5, inset: 5, padding: 6, line: 11, radius: 5, fill: "none", dotted: true, wraps: true },
  quote: { margin: 0, indent: 10, padding: 5, bar: nodes2.value, opacity: 1 },
  table: {
    padding: 5,
    color: nodes2.value,
    boxed: true,
    least: 25,
    header: nodes2.panel,
    rule: nodes2.value,
    headerRule: nodes2.value
  },
  rule: { margin: 0, color: nodes2.rule }
})

// The lines around a node that failed. The editor draws a second one around the
// node that raised, which a subgraph's only has inside it.
const drawFailure = (pen: Pen, { box, node }: Placed): void => {
  const around = (apart: number, strokeWidth: number) => {
    const radius = 8 + apart
    const corners =
      node.shape === "Box" ? 0 : node.shape === "Round" || node.collapsed ? radius : ([radius, 2, radius, 2] as const)
    pen.box(Geometry.inflate(box, apart), corners, { fill: "none", stroke: "#ee0000", strokeWidth, opacity: 0.8 })
  }
  around(failure.apart, failure.width)
  if (node.kind !== "Subgraph") {
    around(6, 3)
  }
}

// A box with the shadow that the canvas draws under it.
const drawRaised = (pen: Pen, { classic }: Theme, box: Box, radius: number | Corners, fill: string): void => {
  pen.box({ ...box, x: box.x + 1, y: box.y + 1 }, radius, { fill: classic.shadow, effect: "shadow" })
  pen.box(box, radius, { fill })
}

const top: Corners = [8, 8, 0, 0]

// What is at the left of a title bar.
const drawTitleBox = (pen: Pen, { classic }: Theme, { box: { x, y }, node }: Placed): void => {
  if (node.kind !== "Subgraph") {
    return node.shape === "Box"
      ? pen.box({ x: x + 10, y: y + 10, width: 10, height: 10 }, 0, { fill: classic.dot })
      : pen.circle({ x: x + 15, y: y + 15 }, 5, { fill: classic.dot })
  }
  pen.box({ x: x + 6, y: y + 5.5, width: 22, height: 20 }, 5, { fill: "#3b82f6" })
  Icons.draw(pen, Icons.nodes, { x: x + 9.9, y: y + 7.4 }, { color: "#ffffff", flipped: true, size: 15, weight: 1.2 })
}

// The first linked socket of a side of a collapsed node stands for all of them.
const drawCollapsedSocket = (
  pen: Pen,
  slots: ReadonlyArray<Slot>,
  places: Placed["inputs"],
  /** How far an arrow is from where it would be on the left side. */
  shift: number
): void => {
  const linked = Array.findFirst(Array.zip(slots, places), ([slot]) => slot.linked)
  Option.map(
    Option.flatMap(linked, ([{ shape }, socket]) => Option.map(socket, (at) => ({ at, shape }))),
    ({ at, shape }) => {
      const paint = { fill: "#668866" }
      if (shape === "Box") {
        return pen.box({ x: at.x - 6.5, y: at.y - 4, width: 14, height: 8 }, 0, paint)
      }
      if (shape === "Arrow") {
        const x = at.x + shift
        return pen.polygon(
          [
            { x: x + 8, y: at.y },
            { x: x - 4, y: at.y - 4 },
            { x: x - 4, y: at.y + 4 }
          ],
          paint
        )
      }
      pen.circle(at, 4, paint)
    }
  )
}

// A light theme lightens every node, those with a color of their own too.
const colorsOf: Painter["colorsOf"] = ({ classic, lighten }, node) => ({
  header: Bodies.lighter(
    Option.getOrElse(node.color, () => classic.bar),
    lighten
  ),
  body: Bodies.lighter(
    Option.getOrElse(node.background, () => classic.body),
    lighten
  )
})

const drawNode = (pen: Pen, theme: Theme, placed: Placed): void => {
  const { badge, box, inputs, node, outputs, widgets } = placed
  const { classic } = theme
  const { width, x, y } = box
  const { body: own, header: bar } = colorsOf(theme, node)
  const body = node.mode === "Bypassed" ? "#ff00ff" : own
  // The canvas fades each thing it draws, so the body shows through the title bar.
  const strength = node.mode === "Bypassed" ? 0.2 : node.mode === "Muted" ? 0.4 : 1
  const radius = node.shape === "Box" ? 0 : 8
  const corners = node.shape === "Card" ? top : radius
  if (node.failed) {
    drawFailure(pen, placed)
  }
  Option.map(Option.all([badge, node.badge]), ([at, text]) =>
    pen.faded(strength, () => {
      pen.box(at, 5, { fill: classic.badge })
      pen.text({ x: at.x + 6, y: at.y + 14.4 }, text, { ...textType, color: classic.badgeText })
    })
  )
  if (node.kind === "Reroute") {
    pen.faded(strength, () => drawRaised(pen, theme, box, corners, body))
    return drawSockets(pen, theme, placed)
  }
  if (node.collapsed) {
    pen.faded(strength, () => {
      drawRaised(pen, theme, box, corners, body)
      drawRaised(pen, theme, box, radius, bar)
      drawTitleBox(pen, theme, placed)
      const title = Array.join(Array.take(Array.fromIterable(Bodies.titleOn(node)), 20), "")
      pen.text({ x: x + titleHeight, y: y + 20 }, title, { ...titleType, color: classic.title })
    })
    drawCollapsedSocket(pen, node.inputs, inputs, 0)
    drawCollapsedSocket(pen, node.outputs, outputs, -2)
    return
  }
  pen.faded(strength, () => {
    drawRaised(pen, theme, box, corners, body)
    pen.box({ x, y, width, height: titleHeight }, node.shape === "Box" ? 0 : top, { fill: bar })
    pen.box({ x, y: y + titleHeight, width, height: 1 }, 0, { fill: "rgba(0,0,0,0.2)" })
    drawTitleBox(pen, theme, placed)
    if (node.kind === "Subgraph") {
      Icons.draw(pen, Icons.enter, { x: x + width - 26, y: y + 7 }, { color: classic.title, weight: 1.2 })
    }
    pen.text(
      { x: x + titleHeight, y: y + 20 },
      ellipsized(Bodies.titleOn(node), titleRoom(node, width), (text) => pen.width(text, titleType), "..."),
      { ...titleType, color: classic.title }
    )
  })
  drawSockets(pen, theme, placed)
  let isFed = false
  for (const placedWidget of widgets) {
    const { widget } = placedWidget
    const isIdle: boolean = isFed && isControl(widget)
    pen.faded(isElement(widget.kind) ? 1 : strength, () =>
      isIdle ? drawIdle(pen, theme, placedWidget) : drawWidget(pen, theme, placedWidget)
    )
    isFed = isIdle || widget.linked
  }
}

const drawSockets = (pen: Pen, theme: Theme, { inputs, node, outputs }: Placed): void => {
  const type: Type = { ...textType, color: theme.classic.text }
  // Any other is beside its widget, which has the label.
  const labeled = new Set(Litegraph.socketRows(node))
  for (const [index, slot] of node.inputs.entries()) {
    Option.map(Option.flatten(Array.get(inputs, index)), (at) => {
      drawSlot(pen, theme, slot, at, undefined)
      if (labeled.has(index)) {
        pen.text({ x: at.x + 10, y: at.y + 5 }, slot.label, type)
      }
    })
  }
  for (const [index, slot] of node.outputs.entries()) {
    Option.map(Option.flatten(Array.get(outputs, index)), (at) => {
      drawSlot(pen, theme, slot, at, "#000000")
      pen.text({ x: at.x - 10, y: at.y + 5 }, slot.label, type, "end")
    })
  }
}

/** The classic look. The canvas blurs in pixels of the screen, so its shadow is the one at 2x. */
export const painter: Painter = {
  arrange,
  colorsOf,
  drawNode: (pen, theme, placed) => drawNode(pen, theme, placed),
  blur: 0.75,
  // A text box that a link feeds keeps its place, with nothing in it but the socket.
  foldedHeight: (_, { kind, linked }) =>
    linked && Litegraph.isGrowing(kind) ? Option.some(widgetHeight + gap) : Option.none(),
  textBox: { line: 11, above: 24, beside: 44 },
  titleWidth: (node, measure) => Math.ceil(measure(Bodies.titleOn(node), titleType)) - titleRoom(node, 0),
  proseHeight: (pen, theme, text, { most, width }) => {
    const box = { x: 0, y: 0, width, height: most }
    return Prose.draw(pen, text, inset(box), sheet(theme)) + 10
  }
}

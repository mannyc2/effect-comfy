/**
 * The widgets and sockets of Nodes 2.0, one at a time: how high each is and how
 * it is drawn. `nodes2.ts` puts them in nodes and `panels.ts` beside what is in a
 * subgraph.
 */
import * as Color from "@effect-diagram/scene/Color"
import { Array, Option, Predicate, String } from "effect"
import type * as NodeSpec from "../../workflow/NodeSpec.ts"
import * as Fonts from "../Fonts.ts"
import type { Measure, PlacedWidget } from "./look.ts"
import type { Theme } from "../Theme.ts"
import { type Box, type Point, type Slot, type Widget, WidgetKind } from "../WorkflowView.ts"
import * as Editors from "./editors.ts"
import * as Icons from "./icons.ts"
import { largest } from "./lists.ts"
import { drop, ellipsized, type Pen, type Type, wrapped } from "./pen.ts"
import * as Previews from "./previews.ts"
import * as Prose from "./prose.ts"
import type { Height } from "./rows.ts"
import { drawSlices, typesOf } from "./slices.ts"
import { colorOf } from "./wires.ts"

/** How far a widget is from either side of its row. */
export const side = 12

// The most colors a palette takes.
const mostColors = 16
// A file from someone else can hold thousands of entries; draw at most this many swatches.
const maxDrawnColors = 256

// Where the colors of a palette go in a row so wide: beside its label, on as
// many lines as they need, with a box to add one after the last.
const paletteOf = (label: string, colors: ReadonlyArray<string>, width: number, measure: Measure) => {
  const shown = Array.take(colors, maxDrawnColors)
  const start = measure(label, { size: 12 }) + 8
  const room = width - start - 72
  const widths = [...Array.map(shown, () => 20), ...(colors.length < mostColors ? [26] : [])]
  const [, boxes] = Array.mapAccum(widths, { x: 0, y: 0 }, ({ x, y }, wide): readonly [Point, Box] => {
    const at = x > 0 && x + wide > room ? { x: 0, y: y + 24 } : { x, y }
    return [
      { x: at.x + wide + 4, y: at.y },
      { x: start + at.x, y: at.y, width: wide, height: 20 }
    ]
  })
  return { boxes, height: largest(boxes, 0, ({ y }) => y + 20) }
}

/** The height of a widget's row so wide. */
export const heightOf = (widget: Widget, width: number, measure: Measure): Height =>
  Option.getOrElse(widget.height, () => kindHeight(widget, width, measure))

const kindHeight = ({ kind, label }: Widget, width: number, measure: Measure): Height =>
  WidgetKind.$match(kind, {
    Number: () => 24,
    Slider: () => 24,
    Choice: ({ file }) => (Option.isSome(file) ? 32 : 24),
    Control: () => 0,
    Toggle: ({ labels }) => (Option.isSome(labels) ? 32 : 24),
    Text: () => 32,
    Color: () => 24,
    Palette: ({ colors }) => Math.max(32, paletteOf(label, colors, width, measure).height),
    Button: () => 24,
    TextBox: () => ({ least: 62 }),
    Markdown: () => ({ least: 62 }),
    Picture: () => ({ least: 228 }),
    Player: () => ({ least: 50 }),
    Model: () => ({ least: 50 }),
    Camera: () => ({ least: 50 }),
    Webcam: () => ({ least: 50 }),
    Output: () => ({ least: 60 }),
    Record: () => 48,
    Resolution: () => 24,
    // Its widgets have rows of their own.
    Rows: () => 0,
    RowTitle: () => 24,
    AddRow: () => 24,
    Special: ({ type }) => Editors.editorOf(type, label).height(width, measure)
  })

export const labelType = ({ nodes2 }: Theme): Type => ({ size: 12, color: nodes2.text })
const valueType = ({ nodes2 }: Theme): Type => ({ size: 12, color: nodes2.value })
const buttonType = (theme: Theme): Type => ({ ...valueType(theme), weight: 500 })

/** The color of a socket whose type has none. */
export const dotColor = "#aaaaaa"

// What is under a socket that is more than a dot of one color.
const ground = "#5c5362"

const square = ({ x, y }: Point, half: number): Box => ({ x: x - half, y: y - half, width: 2 * half, height: 2 * half })

/** A socket: a dot, or a square for a list, in the color of its type. One of several types or another shape is on a ground. */
export const drawDot = (pen: Pen, theme: Theme, { shape, type }: Slot, at: Point): void => {
  const colorFor = (each: string) => Option.getOrElse(colorOf(theme, each), () => dotColor)
  const types = typesOf(type)
  const isPlain = types.length === 1 && (shape === "Circle" || shape === "Grid")
  const isAny = type === "*"
  const fill = isPlain && !isAny ? colorFor(type) : ground
  const edge = { fill: "none", stroke: theme.nodes2.value, strokeWidth: 1, opacity: 0.1 }
  if (shape === "Grid") {
    pen.box(square(at, 4), 1, { fill })
    pen.box(square(at, 3.5), 0.5, edge)
  } else {
    pen.circle(at, 4, { fill })
    pen.circle(at, 3.5, edge)
  }
  if (isPlain) {
    return
  }
  const inner = shape === "Ring" ? 1.2 : 0
  if (types.length === 1) {
    const stroke = isAny ? "#000000" : colorFor(type)
    return pen.circle(at, (3 + inner) / 2, { fill: "none", stroke, strokeWidth: 3 - inner })
  }
  // Three run the other way around than in the classic look.
  const colors = Array.map(types.length > 2 ? Array.reverse(types) : types, (each) => colorFor(each))
  pen.group(shape === "Grid" ? { clip: square(at, 1.8) } : {}, () =>
    drawSlices(pen, at, colors, { inner, outer: 3, divider: 0.24 })
  )
}

// How the two texts of a row are placed: `left` and `right` in from its sides,
// with `taken` between them for something else.
interface Pair {
  readonly left: number
  readonly right: number
  readonly taken?: number
  /** How near to the left side the value can come. */
  readonly from?: number
  /** How much lower than the label the value is. */
  readonly lower?: number
  /** The value's color, when it has one of its own. */
  readonly color?: string
}

// A label and a value in one row. When both do not fit, the label is cut, and
// once nothing is left of it the value is too, which then begins at the left of
// its room. Gives where the label ends.
const drawPair = (
  pen: Pen,
  theme: Theme,
  row: Box,
  [label, value]: readonly [label: string, value: string],
  { color = theme.nodes2.value, left, right, taken = 0, from = left + taken + 8, lower = 0 }: Pair
): number => {
  const [small, large] = [labelType(theme), { ...valueType(theme), color }]
  const shown = ellipsized(value, Math.max(0, row.width - from - right), (text) => pen.width(text, large))
  const least = shown === "" ? 0 : pen.width(shown, large) + 8
  const room = Math.max(0, row.width - left - right - taken - least)
  const name = ellipsized(label, room, (text) => pen.width(text, small))
  const y = row.y + row.height / 2 + drop(12)
  pen.text({ x: row.x + left, y }, name, small)
  if (shown === value) {
    pen.text({ x: row.x + row.width - right, y: y + lower }, shown, large, "end")
  } else {
    pen.text({ x: row.x + from, y: y + lower }, shown, large)
  }
  return row.x + left + pen.width(name, small)
}

// The file of a model without its folder and the two usual endings.
const modelName = (path: string): string =>
  String.replace(Array.lastNonEmpty(String.split(path, /[\\/]/u)), /(?<=.)\.(?:safetensors|sft)$/iu, "")

// A number as this look writes it. Only a slider sets its thousands apart.
const written = (value: number | string, places: number, useGrouping: boolean): string =>
  Predicate.isNumber(value)
    ? new Intl.NumberFormat("en", {
        useGrouping,
        minimumFractionDigits: places,
        maximumFractionDigits: places
      }).format(value)
    : value

const hexOf = ([r, g, b]: NodeSpec.ColorStop["color"]): string => Color.hex(r, g, b)

// The color this far along some stops, flat before the first and after the last.
const colorAt = (stops: Array.NonEmptyReadonlyArray<NodeSpec.ColorStop>, share: number): string => {
  const [before, after] = Array.span(stops, ({ offset }) => offset < share)
  return Option.match(Option.all([Array.last(before), Array.head(after)]), {
    onNone: () => hexOf((share <= stops[0].offset ? stops[0] : Array.lastNonEmpty(stops)).color),
    onSome: ([from, to]) => {
      const part = (share - from.offset) / (to.offset - from.offset)
      const at = (index: 0 | 1 | 2) => from.color[index] + (to.color[index] - from.color[index]) * part
      return hexOf([at(0), at(1), at(2)])
    }
  })
}

// A color as this look writes it: how solid it is follows, in percent, when it
// can be anything else.
const shownColor = (color: string, alpha: boolean): string =>
  Option.match(
    Option.filter(Color.rgba(color), () => alpha),
    {
      onNone: () => color,
      onSome: ([r, g, b, solid]) => `${Color.hex(r, g, b)}${Math.round(solid * 100)}%`
    }
  )

// The mark beside a number that changes after each run.
const drawControl = (pen: Pen, { nodes2 }: Theme, at: Point, mode: string): void => {
  const pill: Box = { x: at.x, y: at.y - 10, width: 36, height: 20 }
  const inside = { x: at.x + 11, y: at.y - 7 }
  if (mode === "fixed") {
    return Icons.draw(pen, Icons.pencilOff, inside, { color: nodes2.icon, size: 14 })
  }
  pen.box(pill, 10, { fill: nodes2.value, opacity: 0.1 })
  if (mode === "increment" || mode === "decrement") {
    return pen.text(
      { x: at.x + 18, y: at.y + drop(12) },
      mode === "increment" ? "+1" : "-1",
      { size: 12, color: nodes2.value },
      "middle"
    )
  }
  Icons.draw(pen, mode === "randomize" ? Icons.shuffle : Icons.repeat, inside, { color: nodes2.value, size: 14 })
}

/** Draws a widget. */
export const drawWidget = (pen: Pen, theme: Theme, { box, widget }: PlacedWidget): void => {
  const { nodes2 } = theme
  const { control, label } = widget
  const row: Box = { x: box.x + side, y: box.y, width: box.width - 2 * side, height: box.height }
  const right = row.x + row.width
  const middle = row.y + row.height / 2
  const field = (radius = 6) => pen.box(row, radius, { fill: nodes2.widget })
  const ends = (icons: readonly [Icons.Icon, Icons.Icon], first: boolean, last: boolean) => {
    const color = nodes2.icon
    Icons.draw(pen, icons[0], { x: row.x + 4, y: middle - 8 }, { color, opacity: first ? 0.5 : 1 })
    Icons.draw(pen, icons[1], { x: right - 20, y: middle - 8 }, { color, opacity: last ? 0.5 : 1 })
  }
  // The mark of a "control after generate" is between the label and the value. A
  // value too long for its room begins `inset` in it.
  const controlled = (text: string, inset: number) => {
    const taken = Option.isSome(control) ? 44 : 0
    const end = drawPair(pen, theme, row, [label, text], { left: 32, right: 32, taken, from: 32 + taken + inset })
    Option.map(control, (mode) => drawControl(pen, theme, { x: end + 4, y: middle }, mode))
  }
  WidgetKind.$match(widget.kind, {
    Number: ({ highest, lowest, places, share, value }) => {
      // One that is too large to count with cannot be changed in steps.
      const stuck = Predicate.isNumber(value) && Math.abs(value) > Number.MAX_SAFE_INTEGER
      field()
      Option.map(share, (full) =>
        pen.group({ clip: row, radius: 6 }, () =>
          pen.box({ ...row, width: row.width * full }, 0, { fill: nodes2.value, opacity: 0.1 })
        )
      )
      ends([Icons.minus, Icons.plus], lowest || stuck, highest || stuck)
      controlled(written(value, places, false), 4)
    },
    Slider: ({ places, share, stops, value }) => {
      field()
      const text = written(value, places, true)
      const end = drawPair(pen, theme, row, [label, text], { left: side, right: 8, taken: 60 })
      const from = end + side
      const to = right - 8 - pen.width(text, valueType(theme)) - 8
      if (Array.isReadonlyArrayNonEmpty(stops)) {
        const fill = pen.gradient(Array.map(stops, ({ color, offset }) => ({ offset, color: hexOf(color) })))
        const thumb = { x: from + 8 + (to - from - 16) * share, y: middle }
        pen.box({ x: from, y: middle - 5, width: to - from, height: 10 }, 5, { fill })
        pen.circle(thumb, 9, { fill: "#000000", opacity: 0.25 })
        return pen.circle(thumb, 8, { fill: colorAt(stops, share) })
      }
      const at = from + 7 + (to - from - 14) * share
      pen.box({ x: from, y: middle - 1, width: to - from, height: 2 }, 1, { fill: nodes2.icon, opacity: 0.2 })
      pen.box({ x: from, y: middle - 1, width: at - from, height: 2 }, 1, { fill: nodes2.value })
      pen.circle({ x: at, y: middle }, 7, { fill: nodes2.value })
    },
    Choice: ({ file, first, last, model, text }) => {
      field()
      if (Option.isNone(file)) {
        ends([Icons.chevronLeft, Icons.chevronRight], first, last)
        return controlled(model ? modelName(text) : text, 8)
      }
      // While there is none, it asks for one.
      const color = text === "" ? nodes2.icon : nodes2.value
      const asked = `Select ${file.value === "model" ? "mesh" : file.value}...`
      drawPair(pen, theme, row, [label, text === "" ? asked : text], { left: side, right: 60, color })
      Icons.draw(pen, Icons.chevronDown, { x: right - 56, y: middle - 8 }, { color: nodes2.icon })
      pen.box({ x: right - 33, y: row.y, width: 1, height: row.height }, 0, { fill: nodes2.rule })
      Icons.draw(pen, Icons.folderSearch, { x: right - 24, y: middle - 8 }, { color })
    },
    Toggle: ({ labels, on }) => {
      field()
      if (Option.isSome(labels)) {
        const texts = [labels.value.off, labels.value.on]
        const natural = Math.max(...Array.map(texts, (text) => pen.width(text, valueType(theme)))) + 40
        const wide = Math.min(natural, (row.width - side - 12) / 2)
        const start = right - 4 - 2 * wide - 4
        drawPair(pen, theme, row, [label, ""], { left: side, right: right - start })
        for (const [index, text] of texts.entries()) {
          const chosen = (index === 1) === on
          const option: Box = { x: start + index * (wide + 4), y: row.y + 4, width: wide, height: 24 }
          if (chosen) {
            pen.box(option, 4, { fill: nodes2.value, opacity: 0.1 })
          }
          const type: Type = { size: 12, color: chosen ? nodes2.value : nodes2.icon }
          pen.text({ x: option.x + wide / 2, y: middle + drop(12) }, text, type, "middle")
        }
        return
      }
      drawPair(pen, theme, row, [label, ""], { left: side, right: 42 })
      const track: Box = { x: right - 38, y: row.y + 2, width: 36, height: 20 }
      pen.box(track, 10, { fill: on ? nodes2.value : nodes2.rule })
      pen.circle({ x: on ? track.x + 25 : track.x + 11, y: middle }, 8, { fill: nodes2.panel })
    },
    // The value has the whole field, so a long one goes over the label's place.
    Text: ({ text }) => {
      field()
      drawPair(pen, theme, row, [label, text], { left: side, right: 8, from: 8, lower: 1 })
    },
    Color: ({ alpha, color }) => {
      field()
      const text = shownColor(color, alpha)
      const start = right - 9 - pen.width(text, valueType(theme)) - 28
      drawPair(pen, theme, row, [label, text], { left: side, right: 9, taken: 28 })
      const swatch: Box = { x: start, y: middle - 8, width: 16, height: 16 }
      if (Option.exists(Color.rgba(color), ([, , , solid]) => solid < 1)) {
        drawChecks(pen, swatch, 4)
      }
      pen.box(swatch, 4, { fill: color })
    },
    Palette: ({ colors }) => {
      const shown = Array.take(colors, maxDrawnColors)
      const { boxes, height } = paletteOf(label, shown, row.width, (text, type) => pen.width(text, type))
      const top = middle - height / 2
      pen.text({ x: row.x, y: middle + drop(12) }, label, labelType(theme))
      for (const [index, { width, x, y }] of boxes.entries()) {
        const color = Array.get(shown, index)
        pen.box({ x: row.x + x + 0.5, y: top + y + 0.5, width: width - 1, height: 19 }, 3.5, {
          fill: Option.getOrElse(color, () => nodes2.widget),
          stroke: nodes2.edge,
          strokeWidth: 1
        })
        if (Option.isNone(color)) {
          pen.text({ x: row.x + x + width / 2, y: top + y + 10 + drop(12) }, "+", labelType(theme), "middle")
        }
      }
      Editors.drawHistory(pen, theme, right, middle)
    },
    Button: () => {
      field(4)
      pen.text({ x: row.x + row.width / 2, y: middle + drop(12) }, label, buttonType(theme), "middle")
    },
    RowTitle: ({ removable }) => {
      const type = labelType(theme)
      const end = right - 32
      const start = end - pen.width(label, type)
      pen.box({ x: row.x, y: middle - 0.5, width: Math.max(0, start - 8 - row.x), height: 1 }, 0, { fill: nodes2.rule })
      pen.text({ x: end, y: middle + drop(12) }, label, type, "end")
      const opacity = removable ? 1 : 0.5
      Icons.draw(pen, Icons.cross, { x: right - 20, y: middle - 8 }, { color: nodes2.value, opacity })
    },
    AddRow: ({ enabled }) =>
      pen.group({ opacity: enabled ? 1 : 0.5 }, () => {
        field(4)
        const type = buttonType(theme)
        const wide = pen.width(label, type)
        const start = row.x + (row.width - wide - 24) / 2
        pen.text({ x: start, y: middle + drop(12) }, label, type)
        Icons.draw(pen, Icons.plus, { x: start + wide + 8, y: middle - 8 }, { color: nodes2.value })
      }),
    Rows: () => {},
    TextBox: ({ text }) => {
      if (!widget.linked) {
        field()
      }
      const line = 15
      const type: Type = { size: 10, family: Fonts.mono, color: nodes2.value }
      // As wide as on a Mac. Where a scroll bar takes room, as on Windows, the
      // editor keeps some 15 more free for it on the right.
      const inner: Box = { x: row.x + side, y: row.y + 24, width: row.width - 28, height: row.height - 32 }
      pen.text({ x: row.x + side, y: row.y + side + 3.6 }, label, { size: 10, color: nodes2.text })
      pen.group({ clip: { ...inner, height: row.height - 24 }, opacity: widget.linked ? 0.5 : 1 }, () =>
        pen.lines(
          { x: inner.x, y: inner.y + 11 },
          wrapped(text, inner.width, (each) => pen.width(each, type), Math.ceil(inner.height / line) + 1),
          type,
          line
        )
      )
    },
    Markdown: ({ text }) => Prose.draw(pen, text, row, sheet(theme)),
    Picture: ({ picture }) => {
      Previews.drawPicture(pen, picture, { x: box.x + 8, y: box.y + 8, width: box.width - 16, height: box.height - 32 })
      const under = { x: box.x + box.width / 2, y: box.y + box.height - 4.3 }
      pen.text(under, Previews.sizeText(picture), valueType(theme), "middle")
    },
    Webcam: () => Previews.drawWebcam(pen, row),
    Player: ({ plays }) => {
      if (plays === "File") {
        drawPlayer(pen, theme, { ...row, height: 64 })
      }
    },
    Model: (stage) => Previews.drawStage(pen, theme, row, stage),
    Camera: () => Previews.drawCamera(pen, theme, row),
    Output: () => pen.box(row, 6, { fill: nodes2.widget, opacity: 0.5 }),
    Record: () => {
      const type = buttonType(theme)
      const text = "Start Recording"
      const start = row.x + (row.width - pen.width(text, type) - 26) / 2
      pen.text({ x: start, y: row.y + 16 + drop(12) }, text, type)
      Icons.draw(
        pen,
        Icons.microphone,
        { x: start + pen.width(text, type) + 12, y: row.y + 9 },
        { color: nodes2.value, size: 14 }
      )
    },
    Resolution: ({ size }) => {
      field()
      const { text, megapixels } = Option.match(size, {
        onNone: () => ({ text: "", megapixels: "\u{2014}" }),
        onSome: ({ x, y }) => ({
          text: `${x} \u{d7} ${y}`,
          megapixels: `${((x * y) / (1024 * 1024)).toFixed(2)} MP`
        })
      })
      const [large, small] = [valueType(theme), { size: 12, color: nodes2.icon }]
      const wide = text === "" ? 0 : pen.width(text, large) + 8
      const start = row.x + (row.width - wide - pen.width(megapixels, small)) / 2
      pen.text({ x: start, y: middle + drop(12) }, text, large)
      pen.text({ x: start + wide, y: middle + drop(12) }, megapixels, small)
    },
    Special: ({ type }) => Editors.editorOf(type, label).draw(pen, theme, row),
    Control: () => {}
  })
}

const drawPlayer = (pen: Pen, { nodes2 }: Theme, card: Box): void => {
  const middle = card.y + card.height / 2
  const right = card.x + card.width
  const type: Type = { size: 14, color: nodes2.value }
  const time = "0:00 / 0:00"
  const from = card.x + 139
  const to = right - 88
  // The track gives way first. What is after it then goes over the edge.
  const end = Math.max(right - 68, from + 20)
  pen.box(card, 8, { fill: nodes2.widget })
  Icons.draw(pen, Icons.play, { x: card.x + 20, y: middle - 8 }, { color: nodes2.icon })
  pen.text({ x: card.x + 48, y: middle + drop(14) }, time, type)
  if (to > from) {
    pen.box({ x: from, y: middle - 1, width: to - from, height: 2 }, 1, { fill: nodes2.rule })
  }
  Icons.draw(pen, Icons.volume, { x: end, y: middle - 8 }, { color: nodes2.icon })
  Icons.draw(pen, Icons.download, { x: end + 32, y: middle - 8 }, { color: nodes2.icon })
}

// The checks under a color that lets through what is behind it.
const drawChecks = (pen: Pen, box: Box, radius: number): void => {
  const count = box.width / 2
  pen.group({ clip: box, radius }, () => {
    for (const index of Array.range(0, count * count - 1)) {
      const [row, column] = [Math.floor(index / count), index % count]
      if ((row + column) % 2 === 1) {
        pen.box({ x: box.x + column * 2, y: box.y + row * 2, width: 2, height: 2 }, 0, { fill: "#808080" })
      }
    }
  })
}

// How the editor sets Markdown in this look.
const sheet = ({ nodes2 }: Theme): Prose.Sheet => ({
  size: 10,
  line: 16,
  color: nodes2.value,
  dialect: { github: true, pictures: true, blends: true, link: nodes2.icon, code: nodes2.accent },
  headings: [
    [15.71, 18.86],
    [12.86, 15.43],
    [11.43, 13.71],
    [10, 12],
    [8.3, 9.96],
    [6.7, 8.04]
  ],
  paragraph: { above: 0, below: 5 },
  code: { fill: nodes2.code, padding: 6, taller: 2 },
  list: { indent: 32, nested: 24, margin: 8, between: 8 },
  trims: false,
  fence: {
    margin: 16,
    inset: 0,
    padding: 16,
    line: 16,
    radius: 4,
    fill: nodes2.code,
    dotted: false,
    wraps: false
  },
  quote: { margin: 5, indent: 0, padding: 7.5, bar: nodes2.accent, opacity: 0.8 },
  table: {
    padding: 8,
    color: nodes2.icon,
    boxed: false,
    least: 0,
    header: "none",
    rule: nodes2.code,
    headerRule: nodes2.value
  },
  rule: { margin: 10, color: nodes2.rule }
})

/** How high Markdown in a node of this width is, up to about `most`. */
export const proseHeight = (
  pen: Pen,
  theme: Theme,
  text: string,
  { most, width }: { readonly width: number; readonly most: number }
): number => Prose.draw(pen, text, { x: 0, y: 0, width: width - 2 * side, height: most }, sheet(theme)) + 8

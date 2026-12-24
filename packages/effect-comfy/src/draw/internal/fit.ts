/**
 * The size a node has where the workflow is laid out anew: what it needs to show
 * all it says, without the room it was dragged to. An author leaves a preview
 * large for the picture that comes, and a prompt small on a full canvas.
 */
import { Array, Number, Option, Predicate } from "effect"
import * as Fonts from "../Fonts.ts"
import { type Node, type Widget, WidgetKind } from "../WorkflowView.ts"
import { largest } from "./lists.ts"
import type { Measure, Painter } from "./look.ts"
import type { Theme } from "../Theme.ts"
import { isNote, isPanel } from "./names.ts"
import { type Pen, wrapped } from "./pen.ts"

// How many lines of a text a node shows, and a note, which is there to be read.
// More make a picture of a few nodes too high to read the rest of it.
const mostLines = { node: 9, note: 30 }

// How wide a node gets for what its rows say. A longer value is cut, as in the
// editor: a file name can be twice as long as anything else in the workflow.
const widest = 300

// How wide a node with a text to read is, by what the text needs.
const textWidths = Array.make(240, 280, 320, 360, 400)

// How wide a picture is, and how high that and a text with headings are at most.
const pictureWidth = 320
const tallest = 420

// What a row has beside its label and its value: the sides of the node and of
// the field, the arrows or buttons at its ends, and a space between the two.
const beside = { text: 60, ends: 100, control: 44, toggle: 80 }

// How high the stage of a 3D scene is, what its camera sees and a webcam's view:
// a view of half its width, and the bars over and under it.
const stageHeight = (kind: WidgetKind): number | undefined =>
  WidgetKind.$is("Model")(kind)
    ? 240
    : WidgetKind.$is("Camera")(kind)
      ? 200
      : WidgetKind.$is("Webcam")(kind)
        ? 160
        : undefined

const isWide = ({ kind }: Widget): boolean => WidgetKind.$is("Picture")(kind) || stageHeight(kind) !== undefined

type Text = Extract<WidgetKind, { readonly _tag: "TextBox" | "Markdown" }>

const isText = (kind: WidgetKind): kind is Text => WidgetKind.$is("TextBox")(kind) || WidgetKind.$is("Markdown")(kind)

const rowWidth = ({ control, kind, label }: Widget, measure: Measure): number => {
  const both = (value: string, rest: number) => measure(label, { size: 12 }) + measure(value, { size: 12 }) + rest
  const mark = Option.isSome(control) ? beside.control : 0
  return WidgetKind.$is("Number")(kind)
    ? both(Predicate.isNumber(kind.value) ? kind.value.toFixed(kind.places) : kind.value, beside.ends + mark)
    : WidgetKind.$is("Choice")(kind)
      ? both(kind.text, beside.ends + mark)
      : WidgetKind.$is("Text")(kind)
        ? both(kind.text, beside.text)
        : WidgetKind.$is("Toggle")(kind)
          ? both(Option.match(kind.labels, { onNone: () => "", onSome: ({ off, on }) => off + on }), beside.toggle)
          : 0
}

/**
 * The node with the size it needs in this look. What there is no room for of a
 * long text is cut off, as it is in the editor. `pen` is one to throw away.
 */
export const fitted = (
  node: Node,
  { painter, pen, theme }: { readonly painter: Painter; readonly pen: Pen; readonly theme: Theme }
): Node => {
  if (node.collapsed || node.kind === "Reroute" || isPanel(node)) {
    return node
  }
  const { textBox } = painter
  const { width: measure } = pen
  const most = isNote(node.classType) ? mostLines.note : mostLines.node
  const linesOf = (text: string, width: number) =>
    wrapped(text, width, (each) => measure(each, { size: 10, family: Fonts.mono }), most + 1)
  // How high a text is, and more than the most it can be when it is too long.
  const textHeight = (kind: Text, width: number): number =>
    WidgetKind.$is("Markdown")(kind)
      ? painter.proseHeight(pen, theme, kind.text, { width, most: tallest + 1 })
      : textBox.above + textBox.line * Math.max(1, linesOf(kind.text, width - textBox.beside).length)
  const highest = (kind: Text): number =>
    WidgetKind.$is("Markdown")(kind) ? tallest : textBox.above + textBox.line * most
  const shown = Array.filter(node.widgets, (widget) => Option.isNone(painter.foldedHeight(node, widget)))
  const texts = Array.getSomes(
    Array.map(shown, ({ kind, linked }) =>
      !linked && isText(kind) && kind.text !== "" ? Option.some(kind) : Option.none()
    )
  )
  const heightOf = (widget: Widget, width: number): number | undefined => {
    const { kind } = widget
    const folded = painter.foldedHeight(node, widget)
    return Option.isSome(folded)
      ? folded.value
      : isText(kind)
        ? Math.min(highest(kind), textHeight(kind, width))
        : WidgetKind.$is("Picture")(kind)
          ? Math.min(tallest, ((width - 16) * kind.picture.height) / kind.picture.width) + 32
          : (stageHeight(kind) ?? widget.height)
  }
  // The narrowest that shows the longest text whole.
  const forText = largest(texts, 0, (text) =>
    Option.getOrElse(
      Array.findFirst(textWidths, (width) => textHeight(text, width) <= highest(text)),
      () => Array.lastNonEmpty(textWidths)
    )
  )
  const forRows = Number.min(
    widest,
    largest(shown, 0, (widget) => (widget.linked ? 0 : rowWidth(widget, measure)))
  )
  const forPicture = Array.some(shown, (widget) => isWide(widget)) ? pictureWidth : 0
  const x = Math.max(forText, forRows, forPicture, painter.titleWidth(node, measure))
  const least: Node = { ...node, size: Option.some({ x, y: 0 }), fitted: true }
  const { width } = painter.arrange(least, measure).box
  return { ...least, widgets: Array.map(node.widgets, (widget) => ({ ...widget, height: heightOf(widget, width) })) }
}

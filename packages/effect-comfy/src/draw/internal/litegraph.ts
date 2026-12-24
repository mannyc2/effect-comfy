/**
 * The size LiteGraph gives a node, by its rows, from ComfyUI_frontend 1.61.13
 * (MIT, Copyright 2013 Javi Agenjo). The editor keeps to it in both looks: in
 * Nodes 2.0 too, a node is never smaller than this.
 */
import { Array, Option, Predicate, Result, String } from "effect"
import type { Measure } from "./look.ts"
import { type Node, type Point, type Widget, WidgetKind } from "../WorkflowView.ts"
import { largest } from "./lists.ts"
import { gap, type Height, least, rowHeight, widgetHeight } from "./rows.ts"
import { isUnder } from "./slots.ts"

// A widget has a row of its own height, but for those that take what is left of
// the node: the least of each is by the element or the canvas the editor gives
// it.
const line = widgetHeight + gap

const kindHeight = (kind: WidgetKind, width: number): Height =>
  WidgetKind.$match(kind, {
    TextBox: () => ({ least: 50 }),
    Markdown: () => ({ least: 50 }),
    Player: () => ({ least: 50 }),
    Model: () => ({ least: 50 }),
    Camera: () => ({ least: 50 }),
    Webcam: () => ({ least: 50 }),
    Output: () => ({ least: 60 }),
    // A video is as wide as the node.
    Picture: ({ picture, video }) => ({
      least: video ? Math.max(64, (width * picture.height) / picture.width) : 220
    }),
    Number: () => line,
    Slider: () => line,
    Choice: () => line,
    Control: () => line,
    Toggle: () => line,
    Text: () => line,
    Color: () => line,
    Palette: () => line,
    Button: () => line,
    Record: () => line,
    Resolution: () => line,
    Rows: () => line,
    RowTitle: () => line,
    AddRow: () => line,
    Special: () => line
  })

/** The height of a widget's row in a node so wide. */
export const heightOf = ({ height, kind }: Pick<Widget, "height" | "kind">, width: number): Height =>
  Option.getOrElse(height, () => kindHeight(kind, width))

/** Whether a widget takes what is left of its node. */
export const isGrowing = (kind: WidgetKind): boolean => !Predicate.isNumber(kindHeight(kind, 0))

// The names of the widgets that a node shows, those in a group of rows too.
const namesOf = ({ widgets }: Node): ReadonlySet<string> =>
  new Set(
    Array.flatMap(widgets, ({ kind, name }) => [
      name,
      ...(WidgetKind.$is("Rows")(kind) ? Array.map(kind.widgets, (field) => field.name) : [])
    ])
  )

/**
 * The inputs with a row of their own at the top of a node, by index. A widget's
 * socket is beside its widget, but when the node shows no widgets they all
 * count. So does one that is linked where the class hides the widget: the
 * editor puts that on top of the first input.
 */
export const socketRows = (node: Node): ReadonlyArray<number> => {
  const names = namesOf(node)
  return Array.getSomes(
    Array.map(node.inputs, ({ linked, widget }, index) =>
      Option.match(widget, {
        onNone: () => true,
        onSome: (name) => names.size === 0 || (linked && !names.has(name))
      })
        ? Option.some(index)
        : Option.none()
    )
  )
}

// What its title, its sockets' labels side by side and its widgets' labels need.
const leastWidth = (node: Node, measure: Measure): number => {
  const widest = (labels: ReadonlyArray<string>) => largest(labels, 0, (label) => measure(label, { size: 12 }))
  const [sockets, beside] = Array.partition(node.inputs, (slot) =>
    Option.isSome(slot.widget) ? Result.fail(slot.label) : Result.succeed(slot.label)
  )
  const left = widest(sockets)
  const right = widest(Array.map(node.outputs, ({ label }) => label))
  const labels = widest(beside)
  return Math.max(
    left + right + 40 + (left > 0 && right > 0 ? 5 : 0),
    labels > 0 ? labels + 104 : 0,
    measure(node.title, { size: 14 }) + 39.9,
    Array.isReadonlyArrayNonEmpty(node.widgets) ? 210 : 140
  )
}

const isPicture = ({ kind }: Widget): boolean => WidgetKind.$is("Picture")(kind)

// It counts a gap after a widget that grows, and then leaves none. A picture
// comes later, once the editor has it.
const leastHeight = (node: Node): number => {
  const rows = Math.max(socketRows(node).length, node.outputs.length, 1) * rowHeight
  const widgets = Array.filter(node.widgets, (widget) => !isPicture(widget))
  const heights = Array.map(widgets, (widget) => heightOf(widget, 0))
  const growing = Array.filter(widgets, ({ kind }) => isGrowing(kind)).length
  return Array.isReadonlyArrayNonEmpty(heights) ? rows + least(heights) + growing * gap + 8 + 6 : rows + 6
}

// Whether the editor leaves a row more than a node with lists that grow needs. It
// adds their items anew when it opens a file, for a moment one too many, but in
// the lists of an option (`model.images`) only when the last of them has no more
// items than the class asks for and an empty one.
const hasSpareRow = ({ inputs }: Node): boolean => {
  const heads = Array.filter(inputs, ({ list }) => Option.contains(list, "Head"))
  return Option.exists(Array.last(heads), (last) => {
    const items = Array.filter(inputs, ({ list, name }) => Option.contains(list, "Item") && isUnder(name, last.name))
    const asked = Array.filter(items, ({ shape }) => shape === "Circle").length
    return items.length <= asked + 1 || Array.some(heads, ({ name }) => !String.includes(name, "."))
  })
}

/**
 * The size of a node's body: what its file has, or the least the editor gives it
 * when it opens one. One that shows a picture has the height for it from its
 * file, also when the editor would make it fit without.
 */
export const sizeOf = (node: Node, measure: Measure): Point => {
  const { x, y } = Option.getOrElse(node.size, () => ({ x: 0, y: 0 }))
  const needed = leastHeight(node)
  const height = !node.fitted
    ? Math.max(y, needed + (hasSpareRow(node) ? rowHeight : 0))
    : Array.some(node.widgets, (widget) => isPicture(widget))
      ? Math.max(y, needed)
      : needed
  return { x: Math.max(x, leastWidth(node, measure)), y: height }
}

/**
 * The two panels at either side of what is in a subgraph: its inputs, with the
 * widgets that its node shows outside, and its outputs. The editor draws them
 * the same way in both looks, as ComfyUI_frontend 1.61.13 shows in a browser.
 */
import { Array, Option, Order, Predicate } from "effect"
import type { Painter, Placed, PlacedWidget } from "./look.ts"
import type { Theme } from "../Theme.ts"
import type { Box, Slot } from "../WorkflowView.ts"
import * as Icons from "./icons.ts"
import { largest, lookup } from "./lists.ts"
import { drop, ellipsized, type Pen } from "./pen.ts"
import { divided, type Height, least, rowHeight } from "./rows.ts"
import { drawDot, drawWidget, heightOf, labelType } from "./nodes2Widgets.ts"

const leastWidth = 225

// Above the first row and below the last.
const padding = 20

// What there is of a row beside its label or widget.
const beside = 40

// Above and below a widget.
const gap = 2

// After its sockets a panel has one to link something new to.
const another: Slot = {
  name: "",
  label: "",
  type: "",
  shape: "Circle",
  linked: false,
  widget: Option.none(),
  list: Option.none(),
  advanced: false
}

/** Where a panel is, with its sockets and widgets. */
export const arrange: Painter["arrange"] = (panel, measure) => {
  const saved = Option.getOrElse(panel.size, () => ({ x: 0, y: 0 }))
  const most = Math.max(leastWidth, saved.x)
  if (panel.kind === "Outputs") {
    const node = { ...panel, inputs: [...panel.inputs, another] }
    const widest = largest(node.inputs, 0, ({ label }) => measure(label, { size: 12 }))
    const height = 2 * padding + node.inputs.length * rowHeight
    const box = { ...node.position, width: Math.min(most, widest + 64), height: Math.max(saved.y, height) }
    return {
      node,
      box,
      inputs: Array.map(node.inputs, (_, row) =>
        Option.some({ x: node.position.x, y: node.position.y + padding + (row + 0.5) * rowHeight })
      ),
      outputs: [],
      widgets: [],
      badge: Option.none(),
      reach: box
    }
  }
  const node = { ...panel, outputs: [...panel.outputs, another] }
  const widgetOf = lookup(Array.map(node.widgets, (widget) => [widget.name, widget] as const))
  // Those that have a widget come after those that have none, and then the empty one.
  const rows = Array.sortWith(
    Array.map(node.outputs, (slot, index) => ({
      index,
      widget: Option.flatMap(slot.widget, (name) => widgetOf(name))
    })),
    ({ index, widget }) => (index === panel.outputs.length ? 2 : Option.isSome(widget) ? 1 : 0),
    Order.Number
  )
  const heights = Array.map(rows, ({ widget }) =>
    Option.match(widget, {
      onNone: (): Height => rowHeight,
      onSome: (each) => {
        const height = heightOf(each, most - beside, measure)
        return Predicate.isNumber(height) ? height + 2 * gap : { least: height.least + 2 * gap }
      }
    })
  )
  const height = Math.max(saved.y, 2 * padding + least(heights))
  // Its sockets stay where they are, so it grows to the left.
  const x = node.position.x + saved.x - most
  const [, placed] = Array.mapAccum(
    Array.zip(rows, divided(heights, height - 2 * padding)),
    node.position.y + padding,
    (y, [row, tall]) => [y + tall, { ...row, y, tall }] as const
  )
  const box = { x, y: node.position.y, width: most, height }
  const socketOf = lookup(Array.map(placed, ({ index, tall, y }) => [index, { x: x + most, y: y + tall / 2 }] as const))
  return {
    node,
    box,
    inputs: [],
    outputs: Array.map(node.outputs, (_, index) => socketOf(index)),
    widgets: Array.getSomes(
      Array.map(placed, ({ tall, widget, y }) =>
        Option.map(widget, (each): PlacedWidget => ({
          widget: each,
          box: { x: x + 16, y: y + gap, width: most - 16, height: tall - 2 * gap }
        }))
      )
    ),
    badge: Option.none(),
    reach: box
  }
}

// Half a frame with round corners, open to the side that has the rows.
const drawBracket = (pen: Pen, { nodes2 }: Theme, { height, y }: Box, edge: number, opens: "Left" | "Right"): void => {
  const isLeft = opens === "Left"
  pen.group({ clip: { x: isLeft ? edge - 13 : edge - 1, y, width: 14, height } }, () =>
    pen.box({ x: isLeft ? edge - 60 : edge, y: y + 1, width: 60, height: height - 2 }, 11, {
      fill: "none",
      stroke: nodes2.value,
      strokeWidth: 2
    })
  )
}

/** Draws a panel. */
export const draw = (pen: Pen, theme: Theme, { box, inputs, node, outputs, widgets }: Placed): void => {
  const isInputs = node.kind === "Inputs"
  const sockets = Array.getSomes(
    Array.map(Array.zip(isInputs ? node.outputs : node.inputs, isInputs ? outputs : inputs), ([slot, place]) =>
      Option.map(place, (at) => ({ slot, at }))
    )
  )
  drawBracket(pen, theme, box, isInputs ? box.x + box.width : box.x, isInputs ? "Left" : "Right")
  // The labels are one block, which is round at its ends.
  const named = new Set(Array.map(widgets, ({ widget }) => widget.name))
  const labels = Array.filter(
    sockets,
    ({ slot }) => slot !== another && !Option.exists(slot.widget, (name) => named.has(name))
  )
  const type = labelType(theme)
  for (const [index, { at, slot }] of labels.entries()) {
    const [above, below] = [index === 0 ? 6 : 0, index === labels.length - 1 ? 6 : 0]
    const row = {
      x: box.x + (isInputs ? 28 : 12),
      y: at.y - rowHeight / 2,
      width: box.width - beside,
      height: rowHeight
    }
    pen.box(row, [above, above, below, below], { fill: theme.nodes2.widget, opacity: 0.5 })
    const text = ellipsized(slot.label, row.width - 24, (part) => pen.width(part, type))
    pen.text({ x: row.x + 12, y: at.y + drop(12) }, text, type)
  }
  for (const widget of widgets) {
    drawWidget(pen, theme, widget)
  }
  for (const { at, slot } of sockets) {
    if (slot !== another) {
      const grip = { x: isInputs ? box.x + 1 : box.x + box.width - 15, y: at.y - 7 }
      Icons.draw(pen, Icons.grip, grip, { color: theme.nodes2.icon, size: 14 })
    }
    drawDot(pen, theme, slot, at)
  }
}

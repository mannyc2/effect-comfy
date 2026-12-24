/**
 * Puts a workflow together: the canvas with its tile, the groups, the links
 * with the labels of hidden ones, and then the nodes over them, in the order
 * the editor paints them.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import type * as Scene from "@effect-diagram/scene/Scene"
import { Array, Option, Record } from "effect"
import type { Measure, Painter, Placed } from "./look.ts"
import type { Theme } from "../Theme.ts"
import type { Box, WorkflowView } from "../WorkflowView.ts"
import { drawGroup, groupBounds } from "./bodies.ts"
import { boxOf, drawLabel, type Label, labelsOf } from "./labels.ts"
import { isPanel } from "./names.ts"
import * as Panels from "./panels.ts"
import type { Pen } from "./pen.ts"
import { boxesOf, colorOf, drawRoutes, type Routes, routesOf, type Wire } from "./wires.ts"

export interface Arranged {
  readonly view: WorkflowView
  readonly nodes: ReadonlyArray<Placed>
  readonly routes: Routes
  readonly labels: ReadonlyArray<Label>
  readonly bounds: Box
}

export const arrange = (view: WorkflowView, painter: Painter, measure: Measure): Arranged => {
  const nodes = Array.map(view.nodes, (node) =>
    isPanel(node) ? Panels.arrange(node, measure) : painter.arrange(node, measure)
  )
  const placed = new Map(Array.map(nodes, (each) => [each.node.id, each] as const))
  const place = (node: string, side: "inputs" | "outputs", slot: number) =>
    Option.flatten(Option.flatMap(Option.fromUndefinedOr(placed.get(node)), (each) => Array.get(each[side], slot)))
  const wires = Array.getSomes(
    Array.map(view.links, (link) =>
      Option.map(
        Option.all([place(link.from.nodeId, "outputs", link.from.slot), place(link.to.nodeId, "inputs", link.to.slot)]),
        ([from, to]): Wire => ({ link, from, to })
      )
    )
  )
  const labels = labelsOf(wires, measure)
  const routes = routesOf(wires)
  return {
    view,
    nodes,
    routes,
    labels,
    bounds: Geometry.union([
      ...Array.map(nodes, ({ reach }) => reach),
      ...Array.map(view.groups, (group) => groupBounds(group, measure)),
      ...Array.map(labels, (label) => boxOf(label)),
      ...boxesOf(routes)
    ]) ?? { x: 0, y: 0, width: 400, height: 200 }
  }
}

const tileFill = (index: number): string => `tile-${index}`

/** The paints that `drawCanvas` draws the theme's tile with, one for each of its shapes. */
export const canvasFills = ({ tile }: Theme): Readonly<Record<string, Scene.FillDef>> =>
  Option.match(tile, {
    onNone: () => ({}),
    onSome: ({ shapes, size }) =>
      Record.fromEntries(
        Array.map(shapes, ({ color, path }, index): readonly [string, Scene.FillDef] => [
          tileFill(index),
          { _tag: "Pattern", kind: "custom", size, color, path }
        ])
      )
  })

/**
 * Draws the canvas in a box. Below half its size the editor leaves the tile
 * out, too fine to see; here a larger one takes its place, so that a workflow
 * of any size has a canvas that looks the same.
 */
export const drawCanvas = (pen: Pen, theme: Theme, { height, width, x, y }: Box, scale: number): void => {
  pen.box({ x, y, width, height }, 0, { fill: theme.canvas })
  if (Option.isNone(theme.tile)) {
    return
  }
  const { shapes } = theme.tile.value
  const larger = 2 ** Math.max(0, Math.ceil(Math.log2(0.5 / scale)))
  pen.group({ to: { x: 0, y: 0, scale: larger } }, () => {
    for (const index of shapes.keys()) {
      pen.box({ x: x / larger, y: y / larger, width: width / larger, height: height / larger }, 0, {
        fill: tileFill(index)
      })
    }
  })
}

/**
 * Draws everything on the canvas. What is faded is under all else and fades as
 * one, so that its links do not show through its nodes.
 */
export const drawWorkflow = (
  pen: Pen,
  painter: Painter,
  theme: Theme,
  { labels, nodes, routes, view }: Arranged
): void => {
  const linkColor = (type: string) => Option.getOrElse(colorOf(theme, type), () => theme.link)
  const drawLayer = (isFaded: boolean) => {
    for (const group of Array.filter(view.groups, ({ faded }) => faded === isFaded)) {
      pen.part(`group-${group.index}`, "group", group.title, () => drawGroup(pen, group))
    }
    drawRoutes(pen, routes, isFaded, (type) => linkColor(type))
    for (const label of Array.filter(labels, ({ faded }) => faded === isFaded)) {
      drawLabel(pen, label, linkColor(label.link.type))
    }
    for (const placed of Array.filter(nodes, ({ node }) => node.faded === isFaded)) {
      const { node } = placed
      pen.part(`node-${node.id}`, "node", node.title, () =>
        isPanel(node) ? Panels.draw(pen, theme, placed) : painter.drawNode(pen, theme, placed)
      )
    }
  }
  pen.group({ opacity: 0.35 }, () => drawLayer(true))
  drawLayer(false)
}

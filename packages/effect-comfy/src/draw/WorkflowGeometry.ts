/**
 * Where everything is in the picture of a workflow, as data: each node with its
 * sockets and widgets, the way of each link, and the groups.
 *
 * It is for a page that shows such a picture and does something with it, as when
 * it marks the widget that a line of code sets, or lights up a link under the
 * pointer. `make` takes what `WorkflowImage.svg` takes and finds the same places.
 *
 * All of it is in the units of the canvas, in which a node has the size that
 * ComfyUI's editor gives it, or `Look.overview` its tile. `picture` says where a
 * point of the canvas is in the picture.
 *
 * @since 0.0.7
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import type * as Text from "@effect-diagram/text/Text"
import { Array, Effect, Option } from "effect"
import { groupColor, upright } from "./internal/bodies.ts"
import type { Placed } from "./internal/look.ts"
import { isPanel } from "./internal/names.ts"
import * as Stage from "./internal/stage.ts"
import { linkColor } from "./internal/wires.ts"
import * as Look from "./Look.ts"
import * as Theme from "./Theme.ts"
import { DrawFailed, type Options } from "./WorkflowImage.ts"
import { type Box, type End, type Point, type Slot, WidgetKind, type WorkflowView } from "./WorkflowView.ts"

/**
 * A socket of a node. `at` is where its links end, which is nowhere for one that
 * the node does not show. In a collapsed node that is one place for all inputs,
 * and one for all outputs. `color` is that of the links of its type. An input
 * that belongs to a widget has the name of that in `widget`.
 *
 * @since 0.0.7
 * @category models
 */
export interface Socket {
  readonly name: string
  readonly label: string
  readonly type: string
  readonly color: string
  readonly widget: Option.Option<string>
  readonly at: Option.Option<Point>
}

/**
 * A widget of a node, by the `name` of the input that it sets, which is empty when
 * the view was made without a spec for the class. `box` is its row, as wide as the
 * node. It has none where the node does not show it: when the node is collapsed,
 * when the widget is folded away, or, in Nodes 2.0, when a link feeds it, which
 * leaves only its socket.
 *
 * @since 0.0.7
 * @category models
 */
export interface Widget {
  readonly name: string
  readonly label: string
  readonly box: Option.Option<Box>
}

/**
 * A node. `box` is all of it, its title bar included. `header` is the color of
 * that bar and `body` of what is under it, before a node that is bypassed or
 * muted is tinted or faded for it.
 *
 * `inputs` and `outputs` are in the order of the view, so that an `End` of a link
 * says which one it is at. `widgets` has the fields of a group of rows after the
 * group itself.
 *
 * @since 0.0.7
 * @category models
 */
export interface Node {
  readonly id: string
  readonly classType: string
  readonly title: string
  readonly kind: "Node" | "Subgraph" | "Reroute" | "Inputs" | "Outputs"
  readonly box: Box
  readonly header: string
  readonly body: string
  readonly inputs: ReadonlyArray<Socket>
  readonly outputs: ReadonlyArray<Socket>
  readonly widgets: ReadonlyArray<Widget>
}

/**
 * A link. `path` is all of its way, from its output to its input, as cubic Bézier
 * curves end to end: the `x` and `y` that it starts at, and then six numbers for
 * each curve, two control points and the point it goes to. Links that run through
 * one dot each have the way to it. A link that is hidden has no path, nor has one
 * with an end that is not shown.
 *
 * @since 0.0.7
 * @category models
 */
export interface Link {
  readonly id: string
  readonly type: string
  readonly color: string
  readonly from: End
  readonly to: End
  readonly path: Option.Option<ReadonlyArray<number>>
}

/**
 * A group of nodes, by its `index` among those of the workflow.
 *
 * @since 0.0.7
 * @category models
 */
export interface Group {
  readonly index: number
  readonly title: string
  readonly color: string
  readonly box: Box
}

/**
 * The picture that a workflow is in. A point of the canvas is in it at its own `x`
 * and `y` times `scale`, and then `x` and `y` further. These are the pixels of an
 * SVG. A PNG has as many times more as it is wider than `width`, which can be less
 * than the `scale` of its options, since the size of a PNG is limited.
 *
 * @since 0.0.7
 * @category models
 */
export interface Picture extends Point {
  readonly width: number
  readonly height: number
  readonly scale: number
}

/**
 * Where everything is in the picture of a workflow. `bounds` is the box around all
 * of it, in units of the canvas.
 *
 * @since 0.0.7
 * @category models
 */
export interface WorkflowGeometry {
  readonly nodes: ReadonlyArray<Node>
  readonly links: ReadonlyArray<Link>
  readonly groups: ReadonlyArray<Group>
  readonly bounds: Box
  readonly picture: Picture
}

const widgetsOf = ({ node, widgets }: Placed): ReadonlyArray<Widget> => {
  const boxes = new Map(Array.map(widgets, ({ box, widget }) => [widget, box] as const))
  return Array.flatMap(node.widgets, (widget) => {
    const fields = Array.map(WidgetKind.$is("Rows")(widget.kind) ? widget.kind.widgets : [], (field): Widget => ({
      name: field.name,
      label: field.label,
      box: Option.fromUndefinedOr(boxes.get(field))
    }))
    // The classic look shows a group of rows as one widget, and Nodes 2.0 each field.
    const box = boxes.get(widget) ?? Geometry.union(Array.getSomes(Array.map(fields, (field) => field.box)))
    return [{ name: widget.name, label: widget.label, box: Option.fromUndefinedOr(box) }, ...fields]
  })
}

/**
 * Where everything is in the picture that `WorkflowImage` makes with the same
 * options. A layout takes a while to find, so for one that is drawn too, start
 * both from the view that `WorkflowImage.place` gives.
 *
 * **Example** (Finding a widget in the picture)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Array, Effect, Option, Schema } from "effect"
 * import { Fonts, Layout, WorkflowGeometry, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const found = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), specs)
 *   const placed = yield* WorkflowImage.place(view, { layout: Layout.tidy })
 *   return yield* WorkflowGeometry.make(placed)
 * })
 * const geometry = await Effect.runPromise(
 *   found.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer))
 * )
 *
 * const latent = Option.getOrThrow(Array.findFirst(geometry.nodes, ({ classType }) => classType === "EmptyLatentImage"))
 * latent.widgets[0].name // => "width"
 * Option.getOrThrow(latent.widgets[0].box).width === latent.box.width // => true
 * ```
 *
 * @since 0.0.7
 * @category constructors
 */
export const make = Effect.fnUntraced(function* (
  view: WorkflowView,
  options: Options = {}
): Effect.fn.Return<WorkflowGeometry, DrawFailed, Text.Fonts> {
  const { look = Look.nodes2, theme = Theme.dark } = options
  const { arranged, stage, to } = yield* Effect.mapError(
    Stage.make(view, options),
    ({ reason }) => new DrawFailed({ reason })
  )
  const paths = new Map(Array.map(arranged.routes.links, ({ link, whole }) => [link, whole] as const))
  const socketsOf = (slots: ReadonlyArray<Slot>, places: Placed["inputs"]) =>
    // The panels of a subgraph have one more place, for a link that is yet to be made.
    Array.map(Array.zip(slots, places), ([{ label, name, type, widget }, at]): Socket => ({
      name,
      label,
      type,
      color: linkColor(theme, type),
      widget,
      at
    }))
  // A panel has neither a title bar nor a body, only its labels.
  const labels = { header: theme.nodes2.widget, body: theme.nodes2.widget }
  return {
    nodes: Array.map(Array.zip(arranged.view.nodes, arranged.nodes), ([node, placed]): Node => ({
      id: node.id,
      classType: node.classType,
      title: node.title,
      kind: node.kind,
      box: placed.box,
      ...(isPanel(node) ? labels : look.painter.colorsOf(theme, node)),
      inputs: socketsOf(node.inputs, placed.inputs),
      outputs: socketsOf(node.outputs, placed.outputs),
      widgets: widgetsOf(placed)
    })),
    links: Array.map(arranged.view.links, (link): Link => ({
      id: link.id,
      type: link.type,
      color: linkColor(theme, link.type),
      from: link.from,
      to: link.to,
      path: Option.fromUndefinedOr(paths.get(link))
    })),
    groups: Array.map(arranged.view.groups, (group): Group => ({
      index: group.index,
      title: group.title,
      color: groupColor(group),
      box: upright(group.box)
    })),
    bounds: arranged.bounds,
    picture: { width: stage.width, height: stage.height, ...to }
  }
})

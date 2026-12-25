/**
 * Puts a workflow in its picture: its nodes where a layout has them, all of it
 * arranged by a look, and where that is in the frame. What draws it and what
 * only says where things are both start here.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import type * as Text from "@effect-diagram/text/Text"
import { Array, Effect, Option } from "effect"
import * as Frame from "../Frame.ts"
import * as Layout from "../Layout.ts"
import * as Look from "../Look.ts"
import * as Theme from "../Theme.ts"
import type { Box, Point, WorkflowView } from "../WorkflowView.ts"
import { arrange, type Arranged } from "./compose.ts"
import type { Stage } from "./frame.ts"
import { laidOut } from "./layout/view.ts"
import * as Pen from "./pen.ts"
import * as Typeset from "./typeset.ts"

/** What of the options of a picture says where things are in it. */
export interface Options {
  readonly layout?: Layout.Layout | undefined
  readonly look?: Look.Look | undefined
  readonly theme?: Theme.Theme | undefined
  readonly frame?: Frame.Frame | undefined
  readonly size?: Frame.Size | undefined
}

/** Why there is no picture. */
export interface Failure {
  readonly reason: string
}

/**
 * A workflow in its picture. A point of the canvas is in the picture at `to`,
 * which scales it and then moves it, and `window` is the part of the canvas that
 * shows. The pen has drawn nothing yet.
 */
export interface Staged {
  readonly pen: Pen.Pen
  readonly arranged: Arranged
  readonly stage: Stage
  readonly to: Point & { readonly scale: number }
  readonly window: Box
}

// The shape of picture that a workflow is laid out for when none is asked for.
const natural: Frame.Size = { width: 1600, height: 1000 }

/** The view with its nodes where the layout has them. */
export const place = Effect.fnUntraced(function* (
  view: WorkflowView,
  { frame = Frame.window(), layout = Layout.saved, look = Look.nodes2, size, theme = Theme.dark }: Options
): Effect.fn.Return<WorkflowView, Failure, Text.Fonts> {
  if (layout.style === "Saved") {
    return view
  }
  const pen = Pen.make(yield* Typeset.measure)
  const room = Option.some(size ?? natural)
  return laidOut(view, layout.style, {
    painter: look.painter,
    theme,
    pen,
    scaleFor: (box) => frame.framing.arrange(box, room).scale
  })
})

/** The view in its picture. */
export const make = Effect.fnUntraced(function* (
  view: WorkflowView,
  options: Options
): Effect.fn.Return<Staged, Failure, Text.Fonts> {
  const { frame = Frame.window(), look = Look.nodes2, size } = options
  const pen = Pen.make(yield* Typeset.measure)
  const arranged = arrange(yield* place(view, options), look.painter, (text, type) => pen.width(text, type))
  const { bounds } = arranged
  const stage = frame.framing.arrange(bounds, Option.fromUndefinedOr(size))
  // A file can have its nodes anywhere.
  if (!(Math.min(stage.width, stage.height) > 0 && Number.isFinite(stage.width * stage.height))) {
    return yield* Effect.fail({ reason: `no picture is ${stage.width} by ${stage.height} pixels` })
  }
  const { canvas, scale } = stage
  // The workflow in the middle of the canvas.
  const to = {
    x: canvas.x + canvas.width / 2 - (bounds.x + bounds.width / 2) * scale,
    y: canvas.y + canvas.height / 2 - (bounds.y + bounds.height / 2) * scale,
    scale
  }
  const window = {
    x: (canvas.x - to.x) / scale,
    y: (canvas.y - to.y) / scale,
    width: canvas.width / scale,
    height: canvas.height / scale
  }
  const isDrawable = Array.every([scale, to.x, to.y], (each) => Number.isFinite(each)) && Geometry.isFiniteBox(window)
  if (!isDrawable || Math.min(scale, window.width, window.height) <= 0) {
    return yield* Effect.fail({ reason: "its nodes are too far apart to fit in a picture" })
  }
  return { pen, arranged, stage, to, window }
})

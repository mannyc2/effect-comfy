/**
 * What a frame is made of: where it puts a workflow in a picture, and what it
 * draws around it.
 */
import type * as Scene from "@effect-diagram/scene/Scene"
import type { Option } from "effect"
import type { Size } from "../Frame.ts"
import type { Theme } from "../Theme.ts"
import type { Box } from "../WorkflowView.ts"
import type { Pen } from "./pen.ts"

/**
 * Where everything goes in a picture: `canvas` is the box that shows the
 * workflow's canvas, `scale` how many pixels a unit of the canvas takes, and
 * `unit` how large the frame's own parts are, 1 in a picture of about 1200 by
 * 1000.
 */
export interface Stage extends Size {
  readonly canvas: Box
  readonly scale: number
  readonly unit: number
}

/**
 * What there is to draw of a workflow: the `canvas`, which fills that of the
 * stage, and the `nodes` with their links and groups.
 */
export interface Layers {
  readonly canvas: () => void
  readonly nodes: () => void
}

/**
 * A frame. `arrange` makes room for `content`, the size of the workflow in
 * canvas units, in a picture of the size asked for, or of the size it needs.
 * `draw` puts the frame around the workflow's layers, with the paints and
 * effects that `defs` names.
 */
export interface Framing {
  readonly arrange: (content: Size, size: Option.Option<Size>) => Stage
  readonly draw: (pen: Pen, theme: Theme, stage: Stage, workflow: Layers) => void
  readonly defs: (theme: Theme, stage: Stage) => Scene.Defs
}

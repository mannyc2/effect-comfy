/**
 * What a frame is made of: where it puts a workflow in a picture, and what it
 * draws around it.
 */
import type { Option } from "effect"
import type { Size } from "../Frame.ts"
import type { Theme } from "../Theme.ts"
import type { Box, Picture } from "../WorkflowView.ts"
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
 * stage, the `nodes` with their links and groups, and the picture that it made
 * (`result`), when the drawing shows that.
 */
export interface Layers {
  readonly result: Option.Option<Picture>
  readonly canvas: () => void
  readonly nodes: () => void
}

/**
 * A frame. `arrange` makes room for `content`, the size of the workflow in
 * canvas units, in a picture of the size asked for, or of the size it needs.
 * `draw` puts the frame around the workflow's layers. One that shows more than the
 * workflow has `pictures` of its own, and a `description` for who cannot see it.
 */
export interface Framing {
  readonly pictures?: ReadonlyArray<Picture>
  readonly description?: string
  readonly arrange: (content: Size, size: Option.Option<Size>) => Stage
  readonly draw: (pen: Pen, theme: Theme, stage: Stage, workflow: Layers) => void
}

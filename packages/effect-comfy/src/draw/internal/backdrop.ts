/**
 * What a backdrop is made of, and what it is painted around.
 */
import type { Option } from "effect"
import type { Theme } from "../Theme.ts"
import type { Box, Picture } from "../WorkflowView.ts"
import type { Pen } from "./pen.ts"

/**
 * The picture that a backdrop fills: its size, the `window` in it, how large the
 * frame's own parts are (`Stage.unit`), and what the workflow made (`result`),
 * when the drawing shows that.
 */
export interface Scenery {
  readonly width: number
  readonly height: number
  readonly window: Box
  readonly unit: number
  readonly theme: Theme
  readonly result: Option.Option<Picture>
}

/** Fills the picture, before the window is drawn on it. */
export type Painting = (pen: Pen, scenery: Scenery) => void

/** The effect that `WorkflowImage.png` draws ahead at a small size, since it is slow at the size of the picture. */
export const softening = "softened"

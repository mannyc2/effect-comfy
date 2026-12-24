/**
 * What a look is made of: where it puts a node's sockets and widgets, and how
 * it paints them.
 */
import type { Option } from "effect"
import type { Theme } from "../Theme.ts"
import type { Box, Node, Point, Widget } from "../WorkflowView.ts"
import type { Pen, Type } from "./pen.ts"

/** A widget and the box it has in its node, which is as wide as the node. */
export interface PlacedWidget {
  readonly widget: Widget
  readonly box: Box
}

/**
 * A node with everything in its place. `box` is all of it, its title bar
 * included. `inputs` and `outputs` say where the links of each socket end,
 * which is nowhere for one that is not drawn. `badge` is over the box, and
 * `reach` is the box with that and with what shows that the node failed.
 */
export interface Placed {
  readonly node: Node
  readonly box: Box
  readonly inputs: ReadonlyArray<Option.Option<Point>>
  readonly outputs: ReadonlyArray<Option.Option<Point>>
  readonly widgets: ReadonlyArray<PlacedWidget>
  readonly badge: Option.Option<Box>
  readonly reach: Box
}

/** How wide a string is when it is set this way. */
export type Measure = (text: string, type: Omit<Type, "color">) => number

/** A look. Its nodes stand on a `shadow`, which is blurred by `blur`. */
export interface Painter {
  readonly arrange: (node: Node, measure: Measure) => Placed
  readonly drawNode: (pen: Pen, theme: Theme, placed: Placed) => void
  readonly blur: number
}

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

/** The colors of a node's title bar and of what is under it. */
export interface NodeColors {
  readonly header: string
  readonly body: string
}

/**
 * A look. `colorsOf` is what it gives a node that runs; one that does not is
 * tinted as it is drawn. Its nodes stand on a `shadow`, which is blurred by `blur`. A line of a
 * text box is `line` high, and as wide as its node but for what is `beside` it.
 * All else in the box is `above` high.
 *
 * `foldedHeight` is how high a widget is of which a node shows only the socket,
 * since a link feeds it, or nothing: none for one that it shows.
 *
 * `titleWidth` is how wide an open node is that shows its title whole, and
 * `proseHeight` how high the Markdown of a node of that width is, up to about
 * `most`. It draws the text to find out, so the pen is one to throw away.
 */
export interface Painter {
  readonly textBox: { readonly line: number; readonly above: number; readonly beside: number }
  readonly arrange: (node: Node, measure: Measure) => Placed
  readonly colorsOf: (theme: Theme, node: Node) => NodeColors
  readonly drawNode: (pen: Pen, theme: Theme, placed: Placed) => void
  readonly titleWidth: (node: Node, measure: Measure) => number
  readonly proseHeight: (
    pen: Pen,
    theme: Theme,
    text: string,
    size: { readonly width: number; readonly most: number }
  ) => number
  readonly foldedHeight: (node: Node, widget: Widget) => Option.Option<number>
  readonly blur: number
}

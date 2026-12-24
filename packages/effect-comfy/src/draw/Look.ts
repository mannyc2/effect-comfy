/**
 * How nodes look: the two ways that ComfyUI's editor has to draw them.
 *
 * @since 0.0.5
 */
import * as Classic from "./internal/classic.ts"
import type { Painter } from "./internal/look.ts"
import * as Nodes2 from "./internal/nodes2.ts"

/**
 * A way to draw the nodes of a workflow.
 *
 * @since 0.0.5
 * @category models
 */
export interface Look {
  /** @internal */
  readonly painter: Painter
}

/**
 * The look that ComfyUI calls Nodes 2.0. Its Cloud and its desktop app start
 * with it, and any server's settings can turn it on.
 *
 * @since 0.0.5
 * @category looks
 */
export const nodes2: Look = { painter: Nodes2.painter }

/**
 * ComfyUI's classic look: nodes as its editor has drawn them on a canvas from
 * the start, and still does by default on a server of your own.
 *
 * @since 0.0.5
 * @category looks
 */
export const classic: Look = { painter: Classic.painter }

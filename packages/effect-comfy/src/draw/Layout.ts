/**
 * Where the nodes of a drawn workflow are.
 *
 * `saved` leaves them where their author put them. The others lay the workflow
 * out anew, for a picture: each node as large as what it has to say, to the
 * right of what feeds it, with links that run around the nodes and not behind
 * them. Of the many ways to do that, each takes the one that is easiest to read
 * in a picture of the size asked for. Groups stay around their nodes. A node in
 * several is in the smallest, and a group that is left with none is left out.
 *
 * A workflow with more than 1,000 nodes and links stays as it was saved, except in
 * `cards`: to lay out its links would take minutes.
 *
 * Only the picture changes: the workflow in the file is as its author saved it.
 *
 * @since 0.0.7
 */
import type { Style } from "./internal/layout/search.ts"

/**
 * A way to lay out a workflow.
 *
 * **Example** (Laying a workflow out for a wide picture)
 *
 * ```ts import.meta.vitest
 * import { NodeServices } from "@effect/platform-node"
 * import { Array, Effect } from "effect"
 * import { Fonts, Frame, Layout, WorkflowImage, WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const drawn = Effect.gen(function* () {
 *   const view = yield* WorkflowView.make(yield* EditorWorkflow.decode(Samples.txt2imgEditor), {})
 *   return yield* WorkflowImage.scene(view, { layout: Layout.tidy, size: Frame.sizes.og })
 * })
 * const scene = await Effect.runPromise(drawn.pipe(Effect.provide(Fonts.layer), Effect.provide(NodeServices.layer)))
 *
 * Array.some(scene.marks, ({ part }) => part === "node-3") // => true
 * ```
 *
 * @since 0.0.7
 * @category models
 */
export interface Layout {
  /** @internal */
  readonly style: Style | "Saved"
}

/**
 * The places that the workflow's author gave its nodes, as the editor shows them.
 *
 * @since 0.0.7
 * @category layouts
 */
export const saved: Layout = { style: "Saved" }

const weights = { behind: 1, crossing: 0.3, back: 0.8, length: 0.6, slant: 0.15, twins: 0.8 }

/**
 * The easiest to read: it weighs how large the labels are against how clearly
 * the links run, and stacks nodes or goes on in a second row where that helps.
 *
 * @since 0.0.7
 * @category layouts
 */
export const tidy: Layout = {
  style: {
    rows: [1, 2, 3],
    stacks: [0, 1, 2, 3, 5, 8],
    inner: [0, 1, 3],
    heights: 6,
    labels: false,
    climbs: true,
    weights
  }
}

/**
 * A column for each step, from the first node to the last, so that no two nodes
 * in a column feed each other. It is the plainest to follow, and wide.
 *
 * @since 0.0.7
 * @category layouts
 */
export const steps: Layout = {
  style: { rows: [1], stacks: [0], inner: [0], heights: 0, labels: false, climbs: false, weights }
}

/**
 * The steps in rows below each other, read as text is. For a long workflow in a
 * high or square picture. One with fewer than four steps has one row.
 *
 * @since 0.0.7
 * @category layouts
 */
export const rows: Layout = {
  style: { rows: [2, 3, 4], stacks: [0], inner: [0, 1, 3], heights: 4, labels: false, climbs: true, weights }
}

/**
 * The nodes close to each other in the order they run, with labels at both ends
 * of each link in place of a line. It has the largest text, and shows best what
 * the nodes are set to.
 *
 * @since 0.0.7
 * @category layouts
 */
export const cards: Layout = {
  style: { rows: [1], stacks: [0], inner: [0], heights: 24, labels: true, climbs: false, weights }
}

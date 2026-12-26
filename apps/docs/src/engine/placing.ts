/** How a page has a workflow laid out. `scripts/layouts.ts` finds every layout again when this file changes. */
import { Frame, Layout, type WorkflowImage } from "effect-comfy/draw"
import type { Arrangement } from "../data/Doc.ts"

export const framed = { frame: Frame.transparent }

export const layouts: Readonly<Record<Arrangement, Layout.Layout>> = {
  tidy: Layout.tidy,
  steps: Layout.steps,
  rows: Layout.rows,
  cards: Layout.cards,
  saved: Layout.saved
}

/** For a column of a page beside the code, whose labels should be large enough to read. */
export const placing = (arrangement: Arrangement): WorkflowImage.Options => ({
  ...framed,
  layout: layouts[arrangement],
  size: { width: 860, height: 820 }
})

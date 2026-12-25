/** How a page has a workflow laid out. `scripts/layouts.ts` finds every layout again when this file changes. */
import { Frame, Layout, type WorkflowImage } from "effect-comfy/draw"
import type { Arrangement } from "../data/Doc.ts"

export const framed = { frame: Frame.transparent }

/** For a column of a page beside the code, whose labels should be large enough to read. */
export const placing: Readonly<Record<Arrangement, WorkflowImage.Options>> = {
  tidy: { ...framed, layout: Layout.tidy, size: { width: 860, height: 820 } },
  saved: { ...framed, layout: Layout.saved }
}

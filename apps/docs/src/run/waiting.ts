/** Why the clock of a run stands still, for one who waits for it. */
import { Array } from "effect"
import type { Take } from "../data/RecipePage.ts"
import type { Run } from "./Run.ts"

export const waitOf = (
  run: Pick<Run, "isReal" | "mode" | "node"> | null,
  takes: ReadonlyArray<Take>
): string | undefined => {
  if (run?.mode !== "live") {
    return undefined
  }
  if (run.node === null) {
    // The page paints its previews before it starts.
    return run.isReal ? "In the queue" : "Getting ready"
  }
  return run.isReal && Array.some(takes, ({ load = 0, node }) => node === run.node && load > 0)
    ? "Reading files"
    : undefined
}

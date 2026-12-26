/** The ways to lay a workflow out, as pages name them. */
import type { Arrangement } from "./Doc.ts"

export const layouts: ReadonlyArray<{
  readonly value: Arrangement
  readonly label: string
  /** What it does, in a few words. */
  readonly note: string
}> = [
  { value: "tidy", label: "Tidy", note: "Clear links, large text" },
  { value: "steps", label: "Steps", note: "A column for each step" },
  { value: "rows", label: "Rows", note: "Steps that wrap like text" },
  { value: "cards", label: "Cards", note: "Names in place of links" },
  { value: "saved", label: "Default", note: "As ComfyUI opens it" }
]

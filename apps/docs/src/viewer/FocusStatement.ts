/** Gives the focus to a statement of the code, for a part of the page that isn't the viewer's own. */
import { Effect, Schema } from "effect"
import { Command } from "effect/ui"

/** Where the code of a node ends: a cable starts there, and the keyboard goes on from there. */
export const endOf = (node: string): string => `[data-statement="${node}"] > .statement-end`

export const FocusStatement = Command.make(
  "docs/viewer/FocusStatement",
  { args: { node: Schema.String } },
  ({ node }) => Effect.sync(() => document.querySelector<HTMLElement>(endOf(node))?.focus({ preventScroll: true }))
)

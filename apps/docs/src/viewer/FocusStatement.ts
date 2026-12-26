/**
 * Goes to a statement of the code, for a part of the page that isn't the
 * viewer's own. An element of another component is out of reach of the usual
 * commands: they find nothing, and say nothing of it.
 */
import { Effect, Schema } from "effect"
import { Command } from "effect/ui"

const statementOf = (node: string): string => `[data-statement="${node}"]`

/** Where the code of a node ends: a cable starts there, and the keyboard goes on from there. */
export const endOf = (node: string): string => `${statementOf(node)} > .statement-end`

const focusEnd = (node: string): void =>
  document.querySelector<HTMLElement>(endOf(node))?.focus({ preventScroll: true })

/** Gives it the focus. */
export const FocusStatement = Command.make(
  "docs/viewer/FocusStatement",
  { args: { node: Schema.String } },
  ({ node }) => Effect.sync(() => focusEnd(node))
)

const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void))
  return Effect.sync(() => cancelAnimationFrame(frame))
})

/** Brings it in sight as well, or the card of the value in it that is open by then. */
export const GoToStatement = Command.make(
  "docs/viewer/GoToStatement",
  { args: { node: Schema.String }, mode: "switch" },
  Effect.fnUntraced(function* ({ node }) {
    focusEnd(node)
    yield* nextFrame
    const statement = document.querySelector(statementOf(node))
    const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches
    const seen = statement?.querySelector(":scope > .statement-card") ?? statement
    seen?.scrollIntoView({ block: "nearest", behavior: isStill ? "instant" : "smooth" })
  })
)

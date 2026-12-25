/** Gives the focus to a part of the page that someone went to, so that the next Tab goes on from there. */
import { Effect, Schema } from "effect"
import { Command } from "effect/ui"

/** Its heading has it, which is a link to the part. A part without one has it itself. */
const inside = (part: HTMLElement): HTMLElement => {
  const heading = part.querySelector<HTMLElement>(".heading-link")
  if (heading === null) {
    part.tabIndex = -1
  }
  return heading ?? part
}

export const FocusPart = Command.make("FocusPart", { args: { part: Schema.String } }, ({ part }) =>
  Effect.sync(() => {
    const element = document.getElementById(part)
    if (element !== null) {
      inside(element).focus({ preventScroll: true })
    }
  })
)

/**
 * Gives the focus to the part of the page that a link led to, for the next Tab
 * and a screen reader to go on from there. A browser does that by itself, but
 * the router takes the click, and when the page stays the same it only scrolls.
 */
import { Array, Effect, Option, Stream } from "effect"
import { Command, Subscription } from "effect/ui"
import { idOf, linkedPartsHere } from "./linked.ts"

const nextFrame = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void))
  return Effect.sync(() => cancelAnimationFrame(frame))
})

/** The heading of a part is a link to it, and says where one is. A part without one has the focus itself. */
const focusOn = (id: string) =>
  Effect.sync(() => {
    const part = document.getElementById(id)
    if (part === null) {
      return
    }
    const heading = Array.findFirst(
      part.querySelectorAll<HTMLElement>(".heading-link"),
      (link) => link.getAttribute("href") === `#${id}`
    )
    if (Option.isNone(heading) && part.tabIndex < 0) {
      part.tabIndex = -1
    }
    Option.getOrElse(heading, () => part).focus({ preventScroll: true })
  })

/**
 * For a dialog that led to another page, once it has closed. Until then nothing
 * under it takes the focus, also when that page was there before.
 */
export const FocusHere = Command.make("docs/app/FocusHere", {}, () =>
  Effect.suspend(() =>
    Option.match(document.activeElement === document.body ? idOf(location.hash) : Option.none(), {
      onNone: () => Effect.void,
      onSome: (id) => focusOn(id)
    })
  )
)

export const FocusLinked = Subscription.make(
  "FocusLinked",
  // The link can be in a dialog, which gives the focus back to its button as it closes.
  Stream.drain(Stream.tap(linkedPartsHere, (id) => Effect.andThen(nextFrame, focusOn(id))))
)

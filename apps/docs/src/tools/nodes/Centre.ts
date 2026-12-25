/** Whatever someone goes to, they are in the middle of it: the canvas of a small screen goes on at both sides, and the keyboard was at a link that is gone. */
import { Effect, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"

const centre = (element: HTMLElement, behavior: ScrollBehavior): void =>
  element.scrollTo({ left: (element.scrollWidth - element.clientWidth) / 2, behavior })

export const Centre = Mount.make(
  "Centre",
  {
    args: {
      /** Another one for each node. */
      on: Schema.String,
      isLess: Schema.Boolean,
      /** Nothing is on its way any more. */
      isStill: Schema.Boolean
    }
  },
  (element: HTMLElement, first, changes) =>
    Effect.gen(function* () {
      let [centred, focused] = [first.on, first.on]
      centre(element, "instant")
      yield* Stream.runForEach(changes, ({ isLess, isStill, on }) =>
        Effect.sync(() => {
          if (on !== centred) {
            centred = on
            centre(element, isLess ? "instant" : "smooth")
          }
          if (isStill && on !== focused) {
            focused = on
            const { activeElement } = document
            // Someone who is in the sheet or in the strip stays there.
            if (activeElement === null || activeElement === document.body || element.contains(activeElement)) {
              element.querySelector<HTMLElement>(".walk-node")?.focus({ preventScroll: true })
            }
          }
        })
      )
      return Component.noop
    })
)

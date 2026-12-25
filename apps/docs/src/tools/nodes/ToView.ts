/** Keeps the one that someone is at in sight, in a row that is longer than the page is wide. */
import { Effect, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"

const show = (element: HTMLElement, behavior: ScrollBehavior): void => {
  const current = element.querySelector("[aria-current]")
  if (current !== null) {
    const [own, all] = [current.getBoundingClientRect(), element.getBoundingClientRect()]
    element.scrollBy({ left: own.left + own.width / 2 - all.left - all.width / 2, behavior })
  }
}

export const ToView = Mount.make(
  "ToView",
  {
    args: {
      /** Another one when someone is at another one. */
      on: Schema.String,
      isLess: Schema.Boolean
    }
  },
  (element: HTMLElement, first, changes) =>
    Effect.gen(function* () {
      let last = first.on
      show(element, "instant")
      yield* Stream.runForEach(changes, ({ isLess, on }) =>
        Effect.sync(() => {
          if (on !== last) {
            last = on
            show(element, isLess ? "instant" : "smooth")
          }
        })
      )
      return Component.noop
    })
)

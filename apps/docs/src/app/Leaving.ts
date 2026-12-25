/**
 * A picture that is a link goes along to the page behind it. The transition
 * between two pages finds it by this mark, which is set before the page that
 * it is on goes away.
 */
import { Effect } from "effect"
import { Component, Mount } from "effect/ui"

const mark = "data-leaving"

export const MarkLeaving = Mount.make("MarkLeaving", {}, (scope: HTMLElement) =>
  Effect.as(
    Effect.acquireRelease(
      Effect.sync(() => {
        const quiet = new AbortController()
        scope.addEventListener(
          "click",
          ({ target }) => {
            for (const each of scope.querySelectorAll(`[${mark}]`)) {
              each.removeAttribute(mark)
            }
            const link = target instanceof Element ? target.closest("a[href]") : null
            link?.querySelector("img")?.setAttribute(mark, "")
          },
          { capture: true, signal: quiet.signal }
        )
        return quiet
      }),
      (quiet) => Effect.sync(() => quiet.abort())
    ),
    Component.noop
  )
)

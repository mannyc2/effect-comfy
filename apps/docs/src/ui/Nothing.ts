/** What a place says while there is nothing in it: what would be there, and how it gets there. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"

export const Nothing = <M, R = never>(
  h: Html.H<M>,
  options: {
    readonly title: string
    readonly words?: string | undefined
    /** What fills the place, or leads out of it. */
    readonly action?: View.Content<M, R> | undefined
  }
) => {
  const { action, title, words } = options
  return h.div.class("nothing").children(
    // A wire that nothing is on the end of.
    h.svg
      .class("nothing-wire")
      .attrs({ viewBox: "0 0 72 24", fill: "none", "aria-hidden": "true" })
      .children(
        h.path.attr("d", "M8 12h13c9 0 9 0 14 0"),
        h.circle.key("from").attrs({ cx: "7", cy: "12", r: "5" }),
        h.circle.key("to").attrs({ cx: "65", cy: "12", r: "5" })
      ),
    h.p.class("nothing-title").children(title),
    words !== undefined && h.p.class("nothing-says").children(words),
    action !== undefined && h.div.class("nothing-action").children(action)
  )
}

/** A heading that can be linked to. The link is beside its words for a pointer that is over them. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

export const Heading = <M, R = never>(
  h: Html.H<M>,
  options: {
    readonly level: 2 | 3 | 4
    /** Its place on the page, as in the page's address. */
    readonly id: string
    readonly words: string
    /** What goes at the end of its line, such as a button. */
    readonly end?: View.Content<M, R> | undefined
  }
) => {
  const { end, id, level, words } = options
  return h.div.class("heading").children(
    h
      .el(`h${level}`)
      .attr("id", id)
      .children(
        words,
        h.a
          .class("heading-link")
          .attrs({ href: `#${id}`, "aria-label": `Link to ${words}` })
          .children(Icon(h, "link"))
      ),
    end
  )
}

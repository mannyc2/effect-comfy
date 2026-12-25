/** A heading that is a link to its own place on the page, for someone to pass on. */
import type { Renderer } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

export const Heading = <M>(
  h: Html.H<M>,
  options: {
    readonly level: 2 | 3 | 4
    /** The part of the page that it begins, as in the page's address. That part has the `id`. */
    readonly id: string
    readonly words: string
    /** Names its link, for what gives it the focus. */
    readonly link?: Renderer.Ref<HTMLAnchorElement> | undefined
  }
) => {
  const { id, level, link, words } = options
  const anchor = link === undefined ? h.a : h.a.ref(link)
  return h
    .el(`h${level}`)
    .attr("class", "heading")
    .children(
      anchor
        .class("heading-link")
        .attr("href", `#${id}`)
        .children(words, h.span.class("heading-sign").children(Icon(h, "link")))
    )
}

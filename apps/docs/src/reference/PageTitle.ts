/** The title of a page of the reference, and the page as Markdown. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { AsText } from "../ui/AsText.ts"

export const PageTitle = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string
    /** The address of the page. */
    readonly href: string
    /** What else there is to know of it. */
    readonly more?: ReadonlyArray<View.Content<M>>
  }
) => {
  const { href, more = [], title } = options
  return h.div
    .class("page-title")
    .children(h.h1(title), h.div.class("entry-meta").children(...more, AsText(h, { key: "as-text", props: { href } })))
}

/** Words that open what is under them, in the page. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

export const Fold = <M>(
  h: Html.H<M>,
  options: { readonly words: string; readonly content: View.Content<M> | string }
) =>
  h.details
    .class("fold")
    .children(h.summary.children(options.words, Icon(h, "down")), h.div.class("fold-content").children(options.content))

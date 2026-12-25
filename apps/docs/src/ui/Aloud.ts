/** What just changed, in words, for those who hear the page: how a run ended, or how much was found. */
import type { Html } from "effect/ui/html"

/** Keep it in the page without words until there are some, since only what changes in a place that was there is read aloud. */
export const Aloud = <M>(h: Html.H<M>, words: string | undefined) =>
  h.p.class("aloud").attr("role", "status").children(words)

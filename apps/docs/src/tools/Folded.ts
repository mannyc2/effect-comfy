/** A node that is folded to its title, as the drawings have it. */
import type { Html } from "effect/ui/html"

export const Folded = <M>(h: Html.H<M>, title: string) =>
  h.span.class("folded").children(h.span.class("folded-title").children(title))

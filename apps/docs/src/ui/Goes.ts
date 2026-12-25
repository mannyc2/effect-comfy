/**
 * An arrow after the name of another page, on a card or a row that is one link
 * to it. Words with the line of a link need none. It goes on a little when the
 * link is pointed at.
 */
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

// The joiner keeps it on the line of the last word.
export const Goes = <M>(h: Html.H<M>) => h.span.class("goes").children("\u{2060}", Icon(h, "go"))

/** Something to know before going on, with what to do about it. Its weight says whether anything is wrong. */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"

/** `wrong` stops what someone wants to do, `doubt` may, and `note` is good to know. */
export type Weight = "wrong" | "doubt" | "note"

const icons: Readonly<Record<Weight, IconName>> = { wrong: "alert", doubt: "alert", note: "note" }

export const Notice = <M, R = never>(
  h: Html.H<M>,
  options: {
    readonly weight: Weight
    /** What is so, in a few words. */
    readonly title: string
    /** Why, and what comes of it. */
    readonly words?: string | undefined
    /** A button, or a few, that answer it. */
    readonly actions?: ReadonlyArray<View.Content<M, R>> | undefined
    /** It comes while someone is on the page, after something they did, so it is read aloud. */
    readonly isNews?: boolean | undefined
  }
) => {
  const { actions = [], isNews = false, title, weight, words } = options
  return h.div
    .class("notice", `is-${weight}`)
    .attr("role", isNews ? (weight === "wrong" ? "alert" : "status") : undefined)
    .children(
      Icon(h, icons[weight]),
      h.div
        .class("notice-words")
        .children(
          h.p.class("notice-title").children(title),
          words !== undefined && h.p.class("notice-says").children(words)
        ),
      actions.length > 0 && h.div.class("notice-actions").children(...actions)
    )
}

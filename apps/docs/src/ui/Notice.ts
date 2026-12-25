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
    /** What is so, in a few words. It can be a button, where the notice is about something in sight. */
    readonly title: View.Content<M, R> | string
    /** Why, and what comes of it. */
    readonly words?: string | undefined
    /** A button, or a few, that answer it. */
    readonly actions?: ReadonlyArray<View.Content<M, R>> | undefined
    /** In a box, or `plain` where it is one of a list or already in a box. */
    readonly look?: "box" | "plain" | undefined
  }
) => {
  const { actions = [], look = "box", title, weight, words } = options
  return h.div
    .class("notice", `is-${weight}`, `is-${look}`)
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

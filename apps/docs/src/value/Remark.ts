/** What there is to say of a workflow or of one of its values, and what would settle it. */
import { Option } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Finding } from "../describe/findings.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { Notice, type Weight } from "../ui/Notice.ts"
import { hostOf } from "./hostOf.ts"

const weights: Readonly<Record<Finding["weight"], Weight>> = { refused: "wrong", likely: "doubt", known: "note" }

export const Remark = <M, R = never>(
  h: Html.H<M>,
  { fix, text, title, weight }: Finding,
  options: {
    /** Its title, where that is more than words. */
    readonly title?: View.Content<M, R> | undefined
    /** Where to get the file that is missing. */
    readonly source?: Option.Option<string> | undefined
    readonly onSetAll: (values: NonNullable<Finding["fix"]>["values"]) => M
  }
) => {
  const { source = Option.none(), title: name = title } = options
  return Notice(h, {
    weight: weights[weight],
    look: "plain",
    title: name,
    words: text,
    actions: [
      ...Option.toArray(
        Option.map(source, (href) =>
          ButtonLink(h, { look: "outline", small: true, href })
            .key("source")
            .children(`Download from ${hostOf(href)}`)
        )
      ),
      ...(fix === undefined
        ? []
        : [
            Button(h, { look: "outline", small: true, onPress: options.onSetAll(fix.values) })
              .key("fix")
              .children(fix.label)
          ])
    ]
  })
}

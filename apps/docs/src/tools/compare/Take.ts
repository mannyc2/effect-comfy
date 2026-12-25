/** The difference to take along: as text for a pull request, or as code that sets the same values. */
import { Array, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { linesOf } from "../../engine/tokens.ts"
import { Sample } from "../../ui/Sample.ts"
import { Tabs } from "../../ui/Tabs.ts"

const Message = UiSchema.TaggedEnum({ Picked: { value: Schema.String } })

export const Take = Html.component({
  name: "Take",
  props: Schema.Struct({
    text: Schema.String,
    /** None where the two differ in more than what is set. */
    program: Schema.optional(Schema.String)
  }),
  model: Schema.Struct({ value: Schema.String }),
  message: Message
}).make({
  init: () => ({ value: "text" }),
  update: { Picked: ($, { value }) => $.set({ value }) },
  view: (h, { value }) => {
    const { program, text } = h.props
    const plain = Array.map(text.split("\n"), (line) => [{ text: line }])
    return h.section
      .class("take")
      .attr("aria-labelledby", "take")
      .children(
        h.h2.attr("id", "take").children("Take it along"),
        Tabs(h, {
          key: "take",
          name: "Take the difference as",
          value: program === undefined ? "text" : value,
          look: "box",
          tabs: [
            {
              value: "text",
              name: "For a pull request",
              body: Sample(h, { key: "text", props: { code: { source: text, lines: plain } } })
            },
            ...(program === undefined
              ? []
              : [
                  {
                    value: "code",
                    name: "As code",
                    body: Sample(h, { key: "code", props: { code: { source: program, lines: linesOf(program, []) } } })
                  }
                ])
          ],
          onPick: (picked) => Message.Picked({ value: picked })
        })
      )
  }
})

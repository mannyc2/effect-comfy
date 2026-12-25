/** A word in a sentence that opens what is behind it: a list of files, a note. */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Popover } from "effect/ui/kit"
import { Icon } from "./Icon.ts"

const Message = UiSchema.TaggedEnum({ RequestedOpen: {}, RequestedClose: {} })

export const Peek = Html.component({
  name: "Peek",
  props: Schema.Struct({
    /** The words that open it. */
    words: Schema.String,
    /** What is in it, as its heading. */
    title: Schema.String
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  slots: ["body"]
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false })
  },
  view: (h, { open }) =>
    Popover(h, {
      props: { open, sideOffset: 8, align: "start" },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        Settled: () => undefined
      },
      view: (popover) =>
        h.span
          .class("choice choice-word")
          .children(
            popover
              .trigger({ element: h.button.class("choice-trigger") })
              .children(
                h.span.class("choice-value").children(h.props.words),
                h.span.class("choice-icon").children(Icon(h, "down"))
              ),
            popover
              .portal(h.div)
              ?.children(
                popover
                  .positioner(h.div)
                  .children(
                    popover
                      .popup(h.div.class("popup peek"))
                      .children(
                        popover.title(h.h2.class("peek-title")).children(h.props.title),
                        h.div.class("peek-body").children(h.slots.body)
                      )
                  )
              )
          )
    })
})

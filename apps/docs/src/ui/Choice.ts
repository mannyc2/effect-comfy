/** One of a few: as a word that can be changed, in a sentence or in code, as a button in a bar, or as a field of a form. */
import { Array, Predicate, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Select } from "effect/ui/kit"
import { Icon } from "./Icon.ts"

export const ChoiceOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  /** What tells it from the others, such as a card's memory. */
  note: Schema.optionalKey(Schema.String)
})
export type ChoiceOption = typeof ChoiceOption.Type

const Message = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Picked: { value: Schema.String }
})

export const Choice = Html.component({
  name: "Choice",
  props: Schema.Struct({
    /** What is chosen, for those who hear the page. */
    name: Schema.String,
    value: Schema.String,
    /** How the chosen one is written, where that isn't its label. */
    shown: Schema.optionalKey(Schema.String),
    options: Schema.Array(ChoiceOption),
    look: Schema.Literals(["word", "code", "button", "field"]),
    disabled: Schema.optionalKey(Schema.Boolean)
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: UiSchema.TaggedEnum({ Picked: { value: Schema.String } })
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    Picked: ($, { value }) => $.evolve({ open: false }).emit({ _tag: "Picked", value })
  },
  view: (h, { open }) => {
    const { disabled = false, look, name, options, shown, value } = h.props
    return Select(h, {
      props: {
        open,
        value,
        disabled,
        items: Array.map(options, ({ label, value: each }) => ({ value: each, label })),
        alignItemWithTrigger: false,
        sideOffset: 8,
        align: "start",
        modal: false
      },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        Picked: ({ value: picked }) => (Predicate.isString(picked) ? Message.Picked({ value: picked }) : undefined),
        Settled: () => undefined
      },
      view: (select) =>
        h.span.class("choice", `choice-${look}`).children(
          select
            .trigger(h.button.class("choice-trigger"))
            .attr("aria-label", name)
            .children(
              shown === undefined
                ? select.value(h.span.class("choice-value"))
                : h.span.class("choice-value").children(shown),
              select.icon(h.span.class("choice-icon")).children(Icon(h, "down"))
            ),
          select.positioner(h.div.class("popup-place")).children(
            select.popup(h.div.class("popup choice-popup").attr("aria-label", name)).children(
              Array.map(options, ({ label, note, value: each }) =>
                select.item({ element: h.div.class("choice-item"), value: each }).children(
                  h.span
                    .class("choice-mark")
                    .attr("aria-hidden", "true")
                    .children(each === value && Icon(h, "check")),
                  select.itemText(h.div.class("choice-label")).children(label),
                  note !== undefined && h.span.class("choice-note").children(note)
                )
              )
            )
          )
        )
    })
  }
})

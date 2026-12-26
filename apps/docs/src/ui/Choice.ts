/** One of a few: as a word that can be changed, in a sentence or in code, as a button in a bar, or as a field of a form. */
import { Array, Predicate, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Select } from "effect/ui/kit"
import { Arrangement } from "../data/Doc.ts"
import { Icon, iconNames } from "./Icon.ts"
import { LayoutArt } from "./LayoutArt.ts"

export const ChoiceOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  /** What tells it from the others, such as a card's memory. */
  note: Schema.optionalKey(Schema.String),
  /** The layout that it stands for, to have a small picture of it. */
  layout: Schema.optionalKey(Arrangement),
  /** It is of another kind than those before it, and has a line above it. */
  isApart: Schema.optionalKey(Schema.Boolean)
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
    /** Above what there is to choose: what it is a choice of. */
    title: Schema.optionalKey(Schema.String),
    /** Before the chosen one, in a bar where nothing else says what it is. */
    icon: Schema.optionalKey(Schema.Literals(iconNames)),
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
    const { disabled = false, icon, look, name, options, shown, title, value } = h.props
    const hasArt = Array.some(options, ({ layout }) => layout !== undefined)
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
            .attrs({ "aria-label": name, "data-tip": icon === undefined ? undefined : name })
            .children(
              icon !== undefined && h.span.class("choice-sign").children(Icon(h, icon)),
              shown === undefined
                ? select.value(h.span.class("choice-value"))
                : h.span.class("choice-value").children(shown),
              select.icon(h.span.class("choice-icon")).children(Icon(h, "down"))
            ),
          select.positioner(h.div.class("popup-place")).children(
            select.popup(h.div.class("popup choice-popup", hasArt && "has-art").attr("aria-label", name)).children(
              title !== undefined && h.p.key("title").class("choice-title").attr("aria-hidden", "true").children(title),
              Array.map(options, ({ isApart = false, label, layout, note, value: each }) =>
                select
                  .item({ element: h.div.class("choice-item", isApart && "is-apart"), value: each })
                  .key(each)
                  .children(
                    h.span
                      .class("choice-mark")
                      .attr("aria-hidden", "true")
                      .children(each === value && Icon(h, "check")),
                    layout !== undefined && LayoutArt(h, layout).attr("aria-hidden", "true"),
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

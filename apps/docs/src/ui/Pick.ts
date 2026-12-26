/**
 * One of many: as a word in a sentence, as a button in a bar, as a field of a
 * form, or as all of what it lies on, such as a box of a drawing. What opens under it has a field to
 * find the one you mean.
 */
import { Array, Option, Predicate, Schema, String } from "effect"
import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Combobox } from "effect/ui/kit"
import { ChoiceOption } from "./Choice.ts"
import { Icon } from "./Icon.ts"

export const PickOption = Schema.Struct({
  ...ChoiceOption.fields,
  /** What it is, in a sentence. */
  says: Schema.optionalKey(Schema.String)
})
export type PickOption = typeof PickOption.Type

const Message = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Typed: { text: Schema.String },
  Picked: { value: Schema.String }
})

/** A name, with the part of it that was typed marked. */
const Found = <M>(h: Html.H<M>, name: string, typed: string): ReadonlyArray<View.Content<M> | string> => {
  const wanted = String.toLowerCase(String.trim(typed))
  return Option.match(
    Option.filter(String.indexOf(String.toLowerCase(name), wanted), () => wanted !== ""),
    {
      onNone: () => [name],
      onSome: (at) => [
        String.slice(name, 0, at),
        h.mark.class("pick-found").children(String.slice(name, at, at + wanted.length)),
        String.slice(name, at + wanted.length)
      ]
    }
  )
}

export const Pick = Html.component({
  name: "Pick",
  props: Schema.Struct({
    /** What is chosen, for those who hear the page. */
    name: Schema.String,
    value: Schema.String,
    /** How the chosen one is written, where that isn't its label. */
    shown: Schema.optionalKey(Schema.String),
    options: Schema.Array(PickOption),
    look: Schema.optional(Schema.Literals(["word", "button", "field", "cover"]))
  }),
  model: Schema.Struct({ open: Schema.Boolean, typed: Schema.String }),
  message: Message,
  events: UiSchema.TaggedEnum({ Picked: { value: Schema.String } })
}).make({
  init: () => ({ open: false, typed: "" }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    Typed: ($, { text }) => $.evolve({ typed: text }),
    Picked: ($, { value }) => $.evolve({ open: false }).emit({ _tag: "Picked", value })
  },
  view: (h, { open, typed }) => {
    const { look = "word", name, options, shown, value } = h.props
    const optionOf = (each: unknown) => Array.findFirst(options, (option) => option.value === each)
    return Combobox(h, {
      props: {
        open,
        value,
        inputValue: typed,
        inputInPopup: true,
        autoHighlight: true,
        items: Array.map(options, ({ label, value: each }) => ({ value: each, label })),
        sideOffset: 8,
        align: "start",
        // Its field stays out of the page's `scroll-padding-top`. There, each letter typed
        // would scroll the page, and bring another name under the mouse, which marks it.
        collisionPadding: { top: 100, right: 5, bottom: 5, left: 5 }
      },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        RequestedInputValue: ({ inputValue }) => Message.Typed({ text: inputValue }),
        Picked: ({ value: picked }) => (Predicate.isString(picked) ? Message.Picked({ value: picked }) : undefined),
        Highlighted: () => undefined,
        Settled: () => undefined
      },
      view: (combobox) =>
        h.span.class("choice", look === "cover" ? "pick-cover" : `choice-${look}`).children(
          combobox
            .trigger(h.button.class("choice-trigger"))
            .attr("aria-label", name)
            .children(
              look !== "cover" &&
                (shown === undefined
                  ? combobox.value(h.span.class("choice-value"))
                  : h.span.class("choice-value").children(shown)),
              combobox.icon(h.span.class("choice-icon")).children(Icon(h, "down"))
            ),
          combobox.positioner(h.div.class("popup-place")).children(
            combobox
              .popup(
                h.div
                  .class("popup pick-popup", Array.some(options, ({ says }) => says !== undefined) && "is-wide")
                  .attr("aria-label", name)
              )
              .children(
                h.div
                  .class("pick-head")
                  .children(
                    Icon(h, "search"),
                    combobox.input(
                      h.input
                        .class("pick-field")
                        .attrs({ "aria-label": name, placeholder: "Find", spellcheck: "false" })
                    )
                  ),
                combobox.empty(h.div.class("pick-none")).children("There is none by that name."),
                combobox.list(h.div.class("pick-list").attr("aria-label", name)).children(
                  Array.map(combobox.items, ({ label, value: each }) => {
                    const { note, says } = Option.getOrElse(optionOf(each), (): Partial<PickOption> => ({}))
                    return combobox.item({ element: h.div.class("choice-item"), value: each }).children(
                      h.span
                        .class("choice-mark")
                        .attr("aria-hidden", "true")
                        .children(each === value && Icon(h, "check")),
                      h.span.class("choice-label").children(...Found(h, label ?? "", typed)),
                      note !== undefined && h.span.class("choice-note").children(note),
                      says !== undefined && h.span.class("pick-says").children(says)
                    )
                  })
                )
              )
          )
        )
    })
  }
})

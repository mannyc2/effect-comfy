/** A page with one part of the kit on it. It keeps the part's value, and writes down what the part sends. */
import { Array, Schema } from "effect"
import { UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Value } from "../../src/data/Doc.ts"

const Message = UiSchema.TaggedEnum({ Set: { value: Value }, Said: { words: Schema.String } })
export type Message = typeof Message.Type

export interface Kept {
  readonly value: Value
  /** The message for another value, which the page then keeps. */
  readonly set: (value: Value) => Message
  readonly say: (words: string) => Message
}

export const open = <R = never>(first: Value, view: (h: Html.H<Message>, kept: Kept) => View.Content<Message, R>) =>
  HtmlPlay.make(
    Html.component({
      name: "Page",
      model: Schema.Struct({ value: Value, sent: Schema.Array(Schema.String) }),
      message: Message
    }).make({
      init: () => ({ value: first, sent: [] }),
      update: {
        Set: ($, { value }) => $.evolve({ value, sent: Array.append($.model.sent, `${value}`) }),
        Said: ($, { words }) => $.evolve({ sent: Array.append($.model.sent, words) })
      },
      view: (h, model) =>
        h.main.children(
          view(h, {
            value: model.value,
            set: (value) => Message.Set({ value }),
            say: (words) => Message.Said({ words })
          }),
          h.p.attr("data-testid", "sent").children(Array.join(model.sent, ", "))
        )
    }),
    {}
  )

/** What the part sent, one after the other. */
export const sent = Locator.testId("sent")
export const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

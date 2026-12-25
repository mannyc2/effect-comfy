/** The search from anywhere on the site: its button, and the keys that open it. */
import { Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Icon } from "../ui/Icon.ts"

const Palette = Component.lazy("Palette", () => import("./Palette.ts").then((module) => module.Palette))

const Message = UiSchema.TaggedEnum({ Opened: {}, Toggled: {}, Closed: {} })

export const Search = Html.component({
  name: "Search",
  model: Schema.Struct({
    isOpen: Schema.Boolean,
    /** It was open before, so what it is made of is there. */
    isLoaded: Schema.Boolean
  }),
  message: Message
}).make({
  init: () => ({ isOpen: false, isLoaded: false }),
  update: {
    Opened: ($) => $.set({ isOpen: true, isLoaded: true }),
    Toggled: ($) => $.set({ isOpen: !$.model.isOpen, isLoaded: true }),
    Closed: ($) => $.evolve({ isOpen: false })
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([
      { key: "k", mod: true, message: Message.Toggled(), whileTyping: true, whileModal: true },
      { key: "/", message: Message.Opened() }
    ])
  ],
  view: (h, { isLoaded, isOpen }) =>
    h.div
      .class("search-place")
      .children(
        h.button
          .class("search-open")
          .attrs({ type: "button", "aria-label": "Search", "aria-keyshortcuts": "Meta+K Control+K /" })
          .on("click", Message.Opened())
          .children(Icon(h, "search"), h.span.children("Search")),
        isLoaded && Palette(h, { props: { open: isOpen }, onEmit: { Closed: () => Message.Closed() } })
      )
})

/** The search from anywhere on the site: its button, and the keys that open it. */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Button } from "../ui/Button.ts"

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
        Button(h, { look: "quiet", small: true, icon: "search", onPress: Message.Opened() })
          .class("search-open")
          .attrs({ "aria-label": "Search", "aria-keyshortcuts": "Meta+K Control+K /" })
          .children(h.span("Search")),
        isLoaded &&
          Palette(h, {
            props: { open: isOpen },
            onEmit: { Closed: () => Message.Closed() },
            fallback: (result) =>
              h.div
                .attr("role", "alert")
                .children(
                  isOpen &&
                    AsyncResult.isFailure(result) &&
                    h.p
                      .class("search-lost")
                      .children(
                        "The search did not load. ",
                        h.a.attrs({ href: "", rel: "external" }).children("Load the page again")
                      )
                )
          })
      )
})

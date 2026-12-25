/** What stands in for a page while its code is on the way. */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type Component, Router } from "effect/ui"
import { Html } from "effect/ui/html"

/** The navigation isn't over while this is there, so that a link to a part of the page finds the part. */
const Waiting = Html.component({
  name: "Waiting",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: () => [Router.unsettled],
  view: (h) => h.div.class("page")
})

/** The `fallback` of a lazy page. An old one can fail to load once the site has a new version, and a fresh start helps. */
export const loading =
  <M>(h: Html.H<M>, href: string) =>
  (result: Component.Lazy.Result) =>
    AsyncResult.isInitial(result)
      ? Waiting(h, { key: "waiting" })
      : h.div
          .class("page")
          .children(
            h.h1("This page did not load"),
            h.p.children(h.a.attrs({ href, rel: "external" }).children("Load it again"))
          )

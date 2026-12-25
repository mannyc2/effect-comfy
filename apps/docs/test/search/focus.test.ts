// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schedule, Schema } from "effect"
import { Component, Router } from "effect/ui"
import { BrowserHost, BrowserRouter, Html } from "effect/ui/html"
import { Pages } from "../../src/data/Pages.ts"
import { DocsRoute } from "../../src/routes.ts"
import { Search } from "../../src/search/Search.ts"

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ route: DocsRoute }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div.children(Search(h, { key: "search" }), h.section.attr("id", "run").children("Run"))
})

const pages = Layer.succeed(
  Pages,
  Pages.of({
    read: (page) => Effect.succeed(page === "search/pages" ? [{ title: "Run", section: "", href: "/guides#run" }] : [])
  })
)

const find = (selector: string) => document.querySelector<HTMLElement>(selector)

/** The page draws, loads and closes things in its own time. */
const until = (check: () => boolean, what: string) =>
  Effect.repeat(Effect.sync(check), {
    until: (is) => is,
    schedule: Schedule.max([Schedule.spaced("10 millis"), Schedule.recurs(200)])
  }).pipe(Effect.map(() => assert.isTrue(check(), what)))

const press = (selector: string) =>
  Effect.map(
    until(() => find(selector) !== null, `${selector} is there`),
    () => {
      find(selector)?.focus()
      find(selector)?.click()
    }
  )

/** Nobody can use it before its field has the focus. */
const open = Effect.andThen(
  press(".search-open"),
  until(() => document.activeElement === find(".search-input"), "the field has the focus")
)
const closed = until(() => find(".search-over") === null, "the search is closed")

describe("the focus, once the search has closed", () => {
  it.live("is on its button again, or on the part that someone went to", () =>
    Effect.gen(function* () {
      const container = document.createElement("div")
      document.body.append(container)
      yield* Layer.build(
        BrowserHost.mount(Page.pipe(Component.provide(pages)), Router.props(DocsRoute), container).pipe(
          Layer.provide(BrowserRouter.layer({ routes: DocsRoute }))
        )
      )
      yield* open
      yield* press(".search-head button")
      yield* closed
      yield* until(() => document.activeElement === find(".search-open"), "the button has the focus")
      yield* open
      yield* press(".search-hit")
      yield* closed
      yield* until(() => document.activeElement === find("#run"), "the part has the focus")
    }).pipe(Effect.scoped)
  )
})

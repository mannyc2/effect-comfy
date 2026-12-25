// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter, Html } from "effect/ui/html"

import { FocusLinked } from "../../src/app/FocusLinked.ts"
import { DocsRoute } from "../../src/routes.ts"
import { Heading } from "../../src/ui/Heading.ts"

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ route: DocsRoute }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: () => [FocusLinked],
  view: (h) =>
    h.div(
      h.a.attrs({ id: "to-main", href: "#main" }).children("Skip to the page"),
      h.a.attrs({ id: "to-step", href: "#run-it" }).children("Run it"),
      h.main
        .attr("id", "main")
        .children(h.section.attr("id", "run-it").children(Heading(h, { level: 2, id: "run-it", words: "Run it" })))
    )
})

const twoFrames = Effect.callback<void>((resume) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resume(Effect.void)))
})

/** Presses the link, and gives what has the focus then. */
const follow = (id: string) =>
  Effect.gen(function* () {
    const link = document.getElementById(id)
    link?.focus()
    link?.click()
    yield* twoFrames
    return document.activeElement
  })

describe("a link to a part of the open page", () => {
  it.live("moves the focus there: to the heading of a step, and to the page itself from the skip link", () =>
    Effect.gen(function* () {
      const container = document.createElement("div")
      document.body.append(container)
      yield* Layer.build(
        BrowserHost.mount(Page, Router.props(DocsRoute), container).pipe(
          Layer.provide(BrowserRouter.layer({ routes: DocsRoute }))
        )
      )
      yield* twoFrames
      assert.strictEqual((yield* follow("to-main"))?.id, "main")
      assert.strictEqual((yield* follow("to-step"))?.className, "heading-link")
      // Once more, to where the address is already.
      assert.strictEqual((yield* follow("to-step"))?.className, "heading-link")
    }).pipe(Effect.scoped)
  )
})

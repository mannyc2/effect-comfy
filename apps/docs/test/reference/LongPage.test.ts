// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter, Html } from "effect/ui/html"
import { FocusLinked } from "../../src/app/FocusLinked.ts"
import { LongPage } from "../../src/reference/LongPage.ts"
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
    LongPage(h, {
      props: { groups: [{ title: "", parts: [{ id: "run", name: "run" }] }] },
      slots: {
        beside: null,
        lead: null,
        body: h.section
          .attrs({ id: "run", "data-part": "run" })
          .children(Heading(h, { level: 2, id: "run", words: "run" }))
      }
    })
})

const frames = (count: number) =>
  Effect.replicateEffect(
    Effect.callback<void>((resume) => void requestAnimationFrame(() => resume(Effect.void))),
    count,
    { discard: true }
  )

const press = (selector: string) =>
  Effect.gen(function* () {
    const element = document.querySelector<HTMLElement>(selector)
    assert.isNotNull(element, selector)
    element?.focus()
    element?.click()
    yield* frames(4)
  })

describe("a page with a list of its parts", () => {
  it.live("has the focus in the part that someone went to, also from the list that lies over it", () =>
    Effect.gen(function* () {
      const container = document.createElement("div")
      document.body.append(container)
      yield* Layer.build(
        BrowserHost.mount(Page, Router.props(DocsRoute), container).pipe(
          Layer.provide(BrowserRouter.layer({ routes: DocsRoute }))
        )
      )
      yield* frames(2)
      yield* press('.contents [data-lists="run"]')
      assert.strictEqual(document.activeElement?.className, "heading-link")
      yield* press(".contents-open button")
      yield* press('.contents-sheet [data-lists="run"]')
      assert.isNull(document.querySelector(".contents-sheet"))
      assert.strictEqual(document.activeElement?.className, "heading-link")
    }).pipe(Effect.scoped)
  )
})

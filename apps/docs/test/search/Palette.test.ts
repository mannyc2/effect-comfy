import { layer } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"
import { Component, Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { PageMissing, Pages } from "../../src/data/Pages.ts"
import { DocsRoute } from "../../src/routes.ts"
import { Palette } from "../../src/search/Palette.ts"

const field = Locator.className("search-input")
const none = Locator.className("search-none")
const partly = Locator.className("search-partly")
const tryAgain = HtmlLocator.role("button", { name: "Try again" })
const option = (name: RegExp) => HtmlLocator.role("option", { name })

/** The search, open, with what its files do. */
const opened = (read: (page: string) => Effect.Effect<unknown, PageMissing>) =>
  HtmlPlay.make(
    Palette.pipe(
      Component.provide(Layer.merge(Layer.succeed(Pages, Pages.of({ read })), Router.memory({ routes: DocsRoute })))
    ),
    { open: true }
  )

layer(TestHost.layer(), { buildPerTest: true })("the search", (it) => {
  it.effect("says that its files are on their way", () =>
    Effect.gen(function* () {
      const play = yield* opened(() => Effect.never)
      yield* play.expect(none).toHaveText("Loading")
    })
  )

  it.effect("says that they did not come, and asks for them again", () =>
    Effect.gen(function* () {
      const isOnline = yield* Ref.make(false)
      const play = yield* opened((page) =>
        Effect.flatMap(Ref.get(isOnline), (is) =>
          is
            ? Effect.succeed(page === "search/pages" ? [{ title: "Guides", section: "", href: "/guides" }] : [])
            : Effect.fail(new PageMissing({ page }))
        )
      )
      yield* play.expect(none).toHaveText("The search did not load. Try again")
      yield* Ref.set(isOnline, true)
      yield* play.click(tryAgain)
      yield* play.expect(option(/Guides/)).toExist()
      yield* play.expect(tryAgain).toBeAbsent()
    })
  )

  it.effect("says for which part of a text it has something, when it has nothing for all of it", () =>
    Effect.gen(function* () {
      const guide = {
        title: "When a run fails",
        section: "",
        href: "/guides/when-a-run-fails",
        words: "out of memory"
      }
      const play = yield* opened((page) => Effect.succeed(page === "search/guides" ? [guide] : []))
      yield* play.type(field, "torch.OutOfMemoryError: out of memory. Tried to allocate 2.00 GiB")
      yield* play.expect(partly).toHaveText("Nothing here has all of that. This is for “out of memory”.")
      yield* play.expect(option(/When a run fails/)).toExist()
      yield* play.type(field, "memory")
      yield* play.expect(option(/When a run fails/)).toExist()
      yield* play.expect(partly).toBeAbsent()
      yield* play.type(field, "Out: of memory!")
      yield* play.expect(option(/When a run fails/)).toExist()
      yield* play.expect(partly).toBeAbsent()
      yield* play.type(field, "zebra crossing")
      yield* play.expect(none).toHaveText("Nothing here has that name.")
      yield* play.expect(partly).toBeAbsent()
    })
  )
})

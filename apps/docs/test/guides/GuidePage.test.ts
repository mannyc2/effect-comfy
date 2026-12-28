import { layer } from "@effect/vitest"
import { Deferred, Effect, Layer, Stream } from "effect"
import { Component, Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"

import { Pages } from "../../src/data/Pages.ts"
import type { Guide as GuideOf } from "../../src/guides/Guide.ts"
import { Guide } from "../../src/guides/pages/GuidePage.ts"
import { PressInPage, RunProgram } from "../../src/program/Programs.ts"
import { DocsRoute } from "../../src/routes.ts"

const guide: GuideOf = {
  id: "get-started",
  title: "Get started",
  summary: "Your first picture.",
  section: "Start here",
  next: [],
  intro: { blocks: [] },
  code: {},
  steps: []
}

layer(TestHost.layer(), { buildPerTest: true })("the page of a guide", (it) => {
  it.effect("opens for someone who comes from a page that needed neither the guide nor the list of all", () =>
    Effect.gen(function* () {
      const arrived = yield* Deferred.make<void>()
      const read = (page: string) => Effect.as(Deferred.await(arrived), page === "guides" ? [guide] : guide)
      const play = yield* HtmlPlay.make(
        Guide.pipe(
          Component.provide(
            Layer.mergeAll(
              Layer.succeed(Pages, Pages.of({ read })),
              Router.memory({ routes: DocsRoute }),
              RunProgram.toLayer(() => Stream.empty),
              PressInPage.toLayer(() => Effect.void)
            )
          )
        ),
        { id: "get-started" }
      )
      yield* Deferred.succeed(arrived, undefined)
      yield* TestHost.settle
      yield* play.expect(HtmlLocator.role("heading", { name: "Get started" })).toExist()
    })
  )
})

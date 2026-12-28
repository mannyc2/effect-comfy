/** The web page that a guide can begin with is there to be used, and the words of the steps are beside it. */
import { layer } from "@effect/vitest"
import { Effect, Layer, Queue, Stream } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

import type { Guide } from "../../src/guides/Guide.ts"
import { GuideView } from "../../src/guides/GuideView.ts"
import { FollowReading } from "../../src/guides/Reading.ts"
import { Output, Seen } from "../../src/program/Output.ts"
import { PressInPage, RunProgram } from "../../src/program/Programs.ts"

const { Button, Field, Words } = Seen.cases
const looks = (words: string, note: string) => [
  Field.make({ value: words }),
  Button.make({ text: "Paint" }),
  Words.make({ text: note })
]
const guide: Guide = {
  id: "web",
  title: "A page",
  summary: "One that paints.",
  section: "Start here",
  next: [],
  intro: { blocks: [] },
  code: {},
  opening: {
    _tag: "WebPage",
    page: { id: "fox", address: "localhost:3000", words: "a fox", before: looks("", ""), after: looks("a fox", "Done") }
  },
  steps: [
    {
      id: "one",
      title: "One",
      words: { blocks: [] },
      meant: {},
      exhibit: { _tag: "Samples", samples: [{ source: "one()", lines: [[{ text: "one()" }]] }] }
    }
  ]
}

const beside = Locator.className("guide-beside")
const inBeside = (what: Locator.Locator) => Locator.inside(beside, what)
const button = (name: string) => HtmlLocator.role("button", { name })
const words = HtmlLocator.role("textbox", { name: "Words for the picture" })
const parts = Locator.className("web-page-parts")
const code = Locator.tag("pre")

const opened = Effect.fnUntraced(function* () {
  const does = yield* Queue.unbounded<Output>()
  const play = yield* HtmlPlay.make(
    GuideView.pipe(
      Component.provide(
        Layer.merge(
          RunProgram.toLayer(() => Stream.fromQueue(does)),
          PressInPage.toLayer(() => Effect.void)
        )
      )
    ),
    { guide, guides: [] }
  )
  return { play, does }
})

layer(TestHost.layer(), { buildPerTest: true })("the page that a guide begins with", (it) => {
  it.effect("is as someone left it when they come back to it from a step", () =>
    Effect.gen(function* () {
      const { does, play } = yield* opened()
      yield* play.type(inBeside(words), "a boat")
      yield* play.click(inBeside(button("Paint")))
      yield* play.mounted(FollowReading, "one")
      yield* play.expect(inBeside(code)).toHaveText("one()")
      yield* play.expect(inBeside(Locator.attr("hidden", ""))).toExist()
      // The run goes on meanwhile.
      yield* Queue.offerAll(does, [
        Output.cases.Began.make({ at: 0 }),
        Output.cases.Shown.make({ at: 1, page: looks("a boat", "A boat") }),
        Output.cases.Ended.make({ at: 2 })
      ])
      yield* TestHost.settle
      yield* play.mounted(FollowReading, "")
      yield* play.expect(inBeside(code)).toBeAbsent()
      yield* play.expect(inBeside(Locator.attr("hidden", ""))).toBeAbsent()
      yield* play.expect(inBeside(parts)).toHaveText("PaintA boat")
      yield* play.expect(inBeside(words)).toHaveValue("a boat")
    })
  )

  it.effect("can be reached by keyboard before the steps, and left again", () =>
    Effect.gen(function* () {
      const { play } = yield* opened()
      yield* play.click(button("Go to the page"))
      yield* play.expect(beside).toBeFocused()
      yield* play.expect(inBeside(parts)).toHaveText("PaintDone")
      yield* play.click(inBeside(button("Back to the text")))
      yield* play.expect(HtmlLocator.role("heading", { name: "A page" })).toBeFocused()
    })
  )
})

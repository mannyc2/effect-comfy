/** A run ends with the page that someone leaves. When they come back, nothing says that it still goes on. */
import { layer } from "@effect/vitest"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { Component, Router, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

import { LivePage } from "../../src/program/LivePage.ts"
import { Output, Seen } from "../../src/program/Output.ts"
import { Program } from "../../src/program/Program.ts"
import { PressInPage, RunProgram } from "../../src/program/Programs.ts"
import { DocsRoute } from "../../src/routes.ts"

const { Began, Printed, Shown } = Output.cases
const Message = UiSchema.TaggedEnum({ Changed: { route: DocsRoute } })
type Message = typeof Message.Type

const field = Locator.className("web-page-field")

/** A site of two pages: the list of guides, which has this in its place, and the reference with nothing. */
const siteOf = <R>(shown: (h: Html.H<Message>) => View.Content<Message, R>) =>
  Html.component({
    name: "Site",
    model: Schema.Struct({ route: DocsRoute }),
    message: Message
  }).make({
    init: () => ({ route: DocsRoute.cases.Guides.make({}) }),
    update: { Changed: (_, { route }) => ({ route }) },
    subscriptions: ({ model }) => [Router.subscription(DocsRoute, model.route, (route) => Message.Changed({ route }))],
    view: (h, { route }) =>
      h.div.children(DocsRoute.guards.Guides(route) ? shown(h) : h.p.key("elsewhere").children("Elsewhere"))
  })

/** Has someone leave the page once this much of a run has come, and go back to it. */
const comeBack = Effect.fnUntraced(function* (options: {
  readonly shown: (h: Html.H<Message>) => View.Content<Message, RunProgram | PressInPage>
  /** What they type into the page of the program first. */
  readonly types?: string
  readonly press: string
  readonly outputs: ReadonlyArray<Output>
}) {
  const does = yield* Queue.unbounded<Output>()
  const programs = Layer.merge(
    RunProgram.toLayer(() => Stream.fromQueue(does)),
    PressInPage.toLayer(() => Effect.void)
  )
  const { back, navigate } = yield* Router.Router
  const play = yield* HtmlPlay.make(siteOf(options.shown).pipe(Component.provide(programs)), {})
  if (options.types !== undefined) {
    yield* play.type(field, options.types)
  }
  yield* play.click(HtmlLocator.role("button", { name: options.press }))
  yield* Queue.offerAll(does, options.outputs)
  yield* TestHost.settle
  yield* navigate("/reference")
  yield* TestHost.settle
  yield* play.expect(Locator.tag("p")).toHaveText("Elsewhere")
  yield* back
  yield* TestHost.settle
  return play
})

const button = (name: string) => HtmlLocator.role("button", { name })
const looks = (words: string, note: string, isBusy = false) => [
  Seen.cases.Field.make({ value: words }),
  Seen.cases.Button.make({ text: "Paint", ...(isBusy && { isOff: true as const }) }),
  Seen.cases.Button.make({ text: "Stop", ...(!isBusy && { isOff: true as const }) }),
  Seen.cases.Words.make({ text: note })
]
const page = {
  id: "fox",
  address: "localhost:3000",
  words: "a fox",
  before: looks("", ""),
  after: looks("a fox", "Succeeded")
}
const code = { source: "paint()", lines: [[{ text: "paint()" }]] }

const site = Layer.merge(TestHost.layer(), Router.memory({ routes: DocsRoute, url: "/guides" }))

layer(site, { buildPerTest: true })("a page that someone left in the middle of a run", (it) => {
  it.effect.each([
    ["before its program was there", []],
    ["while it ran", [Began.make({ at: 0 }), Shown.make({ at: 9, page: looks("a fox", "Queued", true) })]]
  ] as const)("can be used again: the web page of a program, left %s", ([, outputs]) =>
    Effect.gen(function* () {
      const play = yield* comeBack({
        shown: (h) => LivePage(h, { key: "page", props: page }),
        types: "a boat",
        press: "Paint",
        outputs
      })
      yield* play.expect(Locator.className("web-page-parts")).toHaveText("PaintStopSucceeded")
      yield* play.expect(field).toHaveValue("a boat")
      yield* play.click(button("Paint"))
      yield* play.expect(button("Paint")).toBeDisabled()
    })
  )

  it.effect("can be used again: a program with a web page, which doesn't say any more how far it is", () =>
    Effect.gen(function* () {
      const recorded = [Shown.make({ at: 0, page: page.before }), Shown.make({ at: 9, page: page.after })]
      const { address, words } = page
      const play = yield* comeBack({
        shown: (h) =>
          Program(h, {
            key: "program",
            props: { id: "fox", file: "fox.ts", code, outputs: recorded, settings: [], page: { address, words } }
          }),
        types: "a boat",
        press: "Paint",
        outputs: [Began.make({ at: 0 }), Shown.make({ at: 9, page: looks("a boat", "Step 8 of 20", true) })]
      })
      yield* play.expect(Locator.className("web-page-parts")).toHaveText("PaintStopSucceeded")
      yield* play.expect(field).toHaveValue("a boat")
      yield* play.expect(Locator.className("is-running")).toBeAbsent()
      yield* play.click(button("Paint"))
      yield* play.expect(Locator.className("is-running")).toExist()
    })
  )

  it.effect("can be used again: a program, which has what came until then", () =>
    Effect.gen(function* () {
      const play = yield* comeBack({
        shown: (h) =>
          Program(h, { key: "program", props: { id: "fox", file: "fox.ts", code, outputs: [], settings: [] } }),
        press: "Run it",
        outputs: [Began.make({ at: 0 }), Printed.make({ at: 9, line: 0, text: "half a fox" })]
      })
      yield* play.expect(button("Stop")).toBeAbsent()
      yield* play.expect(button("Run it")).toExist()
      yield* play.expect(HtmlLocator.role("list", { name: "What fox.ts prints" })).toHaveText(/half a fox/)
    })
  )
})

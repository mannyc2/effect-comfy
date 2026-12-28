import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Queue, Stream } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

import { DidNotLoad } from "../../src/app/chunk.ts"
import { LivePage } from "../../src/program/LivePage.ts"
import { Output, Seen } from "../../src/program/Output.ts"
import { PressInPage, RunProgram } from "../../src/program/Programs.ts"

const { Began, Ended, Shown } = Output.cases
const { Button, Field, Words } = Seen.cases

const looks = (words: string, note: string, isBusy = false) => [
  Field.make({ value: words }),
  Button.make({ text: "Paint", ...(isBusy && { isOff: true as const }) }),
  Button.make({ text: "Stop", ...(!isBusy && { isOff: true as const }) }),
  Words.make({ text: note })
]
const page = {
  id: "fox",
  address: "localhost:3000",
  words: "a fox",
  before: looks("", ""),
  after: looks("a fox", "Succeeded")
}

/** The page with a program that does what the test tells it to, once it has not loaded as often as there are problems. */
const opened = Effect.fnUntraced(function* (problems: ReadonlyArray<DidNotLoad> = []) {
  const asked: Array<unknown> = []
  const does = yield* Queue.unbounded<Output>()
  const play = yield* HtmlPlay.make(
    LivePage.pipe(
      Component.provide(
        Layer.mergeAll(
          RunProgram.toLayer((args) => {
            asked.push(args)
            return Option.match(Array.get(problems, asked.length - 1), {
              onNone: () => Stream.fromQueue(does),
              onSome: (problem) => Stream.fail(problem)
            })
          }),
          PressInPage.toLayer((args) => Effect.sync(() => void asked.push(args)))
        )
      )
    ),
    page
  )
  const tell = (output: Output) => Effect.andThen(Queue.offer(does, output), TestHost.settle)
  return { asked, play, tell }
})

const button = (name: string) => HtmlLocator.role("button", { name })
const words = HtmlLocator.role("textbox", { name: "Words for the picture" })
const parts = Locator.className("web-page-parts")
const said = HtmlLocator.role("status")

layer(TestHost.layer(), { buildPerTest: true })("LivePage", (it) => {
  it.effect("runs its program with the words that someone types, as often as they press", () =>
    Effect.gen(function* () {
      const { asked, play, tell } = yield* opened()
      yield* play.expect(words).toHaveValue("a fox")
      yield* play.expect(parts).toHaveText("PaintStopSucceeded")
      yield* play.type(words, "a boat")
      yield* play.click(button("Paint"))
      assert.deepStrictEqual(asked, [{ id: "fox", values: {}, visit: { words: "a boat", pressed: "Paint" } }])
      // Nobody hears a button before the program is there.
      yield* play.expect(button("Paint")).toBeDisabled()
      yield* play.expect(button("Stop")).toBeDisabled()
      yield* play.expect(words).toHaveValue("a boat")
      yield* tell(Began.make({ at: 0 }))
      yield* tell(Shown.make({ at: 100, page: looks("a boat", "Queued", true) }))
      yield* play.expect(parts).toHaveText("PaintStopQueued")
      yield* play.click(button("Stop"))
      assert.deepStrictEqual(asked[1], { id: "fox", button: "Stop" })
      yield* tell(Shown.make({ at: 200, page: looks("a boat", "Stopped") }))
      yield* tell(Ended.make({ at: 210 }))
      yield* play.expect(said).toHaveText(/Stopped$/)
      yield* play.type(words, "a barn")
      yield* play.expect(parts).toHaveText("PaintStopStopped")
      yield* play.click(button("Paint"))
      assert.deepStrictEqual(asked[2], { id: "fox", values: {}, visit: { words: "a barn", pressed: "Paint" } })
    })
  )

  it.effect("says so when its program does not load, and can be tried again", () =>
    Effect.gen(function* () {
      const { asked, play } = yield* opened([new DidNotLoad({ cause: "offline" })])
      yield* play.click(button("Paint"))
      const problem = "This part of the page did not load. Load the page again."
      yield* play.expect(Locator.className("result-problem")).toHaveText(problem)
      yield* play.expect(said).toHaveText(problem)
      yield* play.expect(parts).toHaveText("PaintStopSucceeded")
      yield* play.click(button("Paint"))
      assert.strictEqual(asked.length, 2)
      yield* play.expect(Locator.className("result-problem")).toBeAbsent()
    })
  )
})

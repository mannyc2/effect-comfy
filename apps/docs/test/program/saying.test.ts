import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Queue, Stream } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

import { Output } from "../../src/program/Output.ts"
import { Program } from "../../src/program/Program.ts"
import { RunProgram } from "../../src/program/Programs.ts"
import { sayingOf } from "../../src/program/saying.ts"

const { Began, Ended, Printed } = Output.cases
const began = Began.make({ at: 0 })
const printed = (...texts: ReadonlyArray<string>) => Array.map(texts, (text) => Printed.make({ at: 100, text }))

describe("what is read aloud of a run", () => {
  it("is how long it took and how much it printed", () => {
    assert.strictEqual(sayingOf([began, ...printed("a")]), "Running")
    const saying = (...texts: ReadonlyArray<string>) =>
      sayingOf([began, ...printed(...texts), Ended.make({ at: 4300 })])
    assert.strictEqual(saying(), "Done in 4.3 seconds. It printed nothing.")
    assert.strictEqual(saying("a"), "Done in 4.3 seconds. It printed one line.")
    assert.strictEqual(saying("a", "b\nc"), "Done in 4.3 seconds. It printed 3 lines.")
  })

  it("is what it failed with, or that someone stopped it", () => {
    const outputs = [began, ...printed("a", "RunFailed: Value not in list\n  node 3")]
    assert.strictEqual(
      sayingOf([...outputs, Ended.make({ at: 900, how: "failed" })]),
      "Failed: RunFailed: Value not in list node 3"
    )
    assert.strictEqual(sayingOf([...outputs, Ended.make({ at: 900, how: "stopped" })]), "Stopped")
  })
})

layer(TestHost.layer(), { buildPerTest: true })("a program that runs", (test) => {
  test.effect("says so in a place that was there before", () =>
    Effect.gen(function* () {
      const does = yield* Queue.unbounded<Output>()
      const play = yield* HtmlPlay.make(
        Program.pipe(Component.provide(RunProgram.toLayer(() => Stream.fromQueue(does)))),
        { id: "fox", file: "fox.ts", code: { source: "", lines: [[]] }, outputs: [], settings: [] }
      )
      const tell = (output: Output) => Effect.andThen(Queue.offer(does, output), TestHost.settle)
      const status = Locator.className("aloud")
      yield* play.expect(status).toHaveAttribute("role", "status")
      yield* play.expect(status).toHaveText("")
      yield* play.click(HtmlLocator.role("button", { name: "Run it" }))
      yield* play.expect(status).toHaveText("Running")
      yield* tell(began)
      yield* tell(Ended.make({ at: 2000 }))
      yield* play.expect(status).toHaveText("Done in 2 seconds. It printed nothing.")
      yield* play.click(HtmlLocator.role("button", { name: "Run it" }))
      yield* play.click(HtmlLocator.role("button", { name: "Stop" }))
      yield* play.expect(status).toHaveText("Stopped")
    })
  )
})

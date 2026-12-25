import { assert, layer, vi } from "@effect/vitest"
import { Array, Effect, Queue, Stream, String } from "effect"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

import type { Code } from "../../src/data/Doc.ts"
import { settingsIn } from "../../src/program/forPage.ts"
import { DidNotLoad } from "../../src/app/chunk.ts"
import { Output } from "../../src/program/Output.ts"
import { Program } from "../../src/program/Program.ts"
import { RunProgram } from "../../src/program/Programs.ts"

const { Began, Ended, Printed, Saved, Stepped, Worked } = Output.cases

/** Code whose lines are in these tokens. */
const codeOf = (lines: ReadonlyArray<ReadonlyArray<string>>): Code => ({
  source: Array.join(
    Array.map(lines, (tokens) => Array.join(tokens, "")),
    "\n"
  ),
  lines: Array.map(lines, (tokens) => Array.map(tokens, (text) => ({ text })))
})
const code = codeOf([
  ["const asked = { text: ", '"a fox"', ", steps: ", "20", " }"],
  ["const image = yield* paint(asked)"],
  ["yield* Console.log(image.name)"],
  ["yield* fs.writeFile(image.name, image.bytes)"]
])
const outputs = [
  Began.make({ at: 0 }),
  Printed.make({ at: 2000, line: 2, text: "fox.png" }),
  Saved.make({ at: 2400, line: 3, path: "fox.png", href: "/pictures/fox.webp" }),
  Ended.make({ at: 2500 })
]
const fox = { id: "fox", file: "fox.ts", code, outputs, settings: settingsIn(code.source) }

type Props = Component.Props<typeof Program>

/** The component with a program that does what the test tells it to. */
const opened = Effect.fnUntraced(function* (props: Props) {
  const asked: Array<unknown> = []
  const does = yield* Queue.unbounded<Output>()
  const play = yield* HtmlPlay.make(
    Program.pipe(
      Component.provide(
        RunProgram.toLayer((args) => {
          asked.push(args)
          return Stream.fromQueue(does)
        })
      )
    ),
    props
  )
  const tell = (output: Output) => Effect.andThen(Queue.offer(does, output), TestHost.settle)
  return { asked, play, tell }
})

const button = (name: string) => HtmlLocator.role("button", { name })
const field = HtmlLocator.role("textbox", { name: "Its new value" })
const time = HtmlLocator.role("slider")
const shown = Locator.className("program-code")
const printed = HtmlLocator.role("list", { name: "What fox.ts prints" })

layer(TestHost.layer(), { buildPerTest: true })("Program", (it) => {
  it.effect("shows what it did when the site was built, until someone runs it", () =>
    Effect.gen(function* () {
      const { asked, play, tell } = yield* opened(fox)
      yield* play.expect(printed).toHaveText("fox.pngIt saved fox.png.")
      yield* play.click(button("Run it"))
      assert.deepStrictEqual(asked, [{ id: "fox", values: {} }])
      yield* play.expect(printed).toHaveText("")
      yield* tell(Began.make({ at: 0 }))
      yield* tell(Printed.make({ at: 900, line: 2, text: "other.png" }))
      yield* play.expect(printed).toHaveText("other.png")
      yield* play.expect(button("Stop")).toExist()
      yield* tell(Ended.make({ at: 1000 }))
      yield* play.expect(button("Run it")).toExist()
      yield* play.expect(printed).toHaveText("other.png")
    })
  )

  it.effect("runs with the values that someone put in the code, by the keyboard alone", () =>
    Effect.gen(function* () {
      const { asked, play } = yield* opened(fox)
      yield* play.focus(button("Change a fox"))
      yield* play.press("Enter")
      yield* play.expect(field).toBeFocused()
      yield* play.expect(field).toHaveValue("a fox")
      yield* play.type(field, 'a "red" boat')
      yield* play.press("Enter")
      assert.deepStrictEqual(asked, [{ id: "fox", values: { "0:22": 'a "red" boat' } }])
      const changed = button('Change a "red" boat')
      yield* play.expect(changed).toHaveText('"a \\"red\\" boat"')
      yield* play.expect(changed).toBeFocused()
    })
  )

  it.effect("has nothing at work any more once someone stops it", () =>
    Effect.gen(function* () {
      const { play, tell } = yield* opened(fox)
      yield* play.click(button("Run it"))
      yield* tell(Began.make({ at: 0 }))
      const node = { id: "3", name: "KSampler", type: "LATENT" }
      yield* tell(Worked.make({ at: 800, server: "127.0.0.1:8188", prompt: "one", node }))
      yield* tell(Stepped.make({ at: 900, prompt: "one", step: 1, steps: 20 }))
      yield* play.expect(time).toHaveAttribute("aria-valuetext", "KSampler, the start")
      yield* play.click(button("Stop"))
      yield* play.expect(button("Run it")).toExist()
      yield* play.expect(time).toHaveAttribute("aria-valuetext", "the start")
    })
  )

  it.effect("says that what is shown is of other values than those in the code, also after a run with new ones", () =>
    Effect.gen(function* () {
      const { play, tell } = yield* opened(fox)
      const stale = Locator.className("is-stale")
      const steps = (from: string, to: string) =>
        Effect.gen(function* () {
          yield* play.click(button(`Change ${from}`))
          yield* play.type(field, to)
          yield* play.blur(field)
        })
      yield* play.expect(stale).toBeAbsent()
      yield* steps("20", "8")
      yield* play.expect(stale).toExist()
      yield* play.click(button("Run it"))
      yield* tell(Began.make({ at: 0 }))
      yield* tell(Ended.make({ at: 1000 }))
      yield* play.expect(stale).toBeAbsent()
      yield* steps("8", "9")
      yield* play.expect(stale).toExist()
      yield* steps("9", "8")
      yield* play.expect(stale).toBeAbsent()
    })
  )

  it.effect("says why it doesn't run, next to the code, which stays", () =>
    Effect.gen(function* () {
      const lost = new DidNotLoad({ cause: "offline" })
      const play = yield* HtmlPlay.make(
        Program.pipe(Component.provide(RunProgram.toLayer(() => Stream.fail(lost)))),
        fox
      )
      yield* play.click(button("Run it"))
      yield* play.expect(printed).toHaveText(lost.message)
      yield* play.expect(shown).toHaveText(/^const asked = /)
      yield* play.expect(button("Run it")).toExist()
    })
  )

  it.effect("gives a value back as it was, with the focus, to whoever presses Escape", () =>
    Effect.gen(function* () {
      const { play } = yield* opened(fox)
      yield* play.click(button("Change 20"))
      yield* play.type(field, "8")
      yield* play.press("Escape")
      yield* play.expect(button("Change 20")).toBeFocused()
      yield* play.expect(button("Undo changes")).toBeAbsent()

      // What they had put there before is what it was.
      yield* play.click(button("Change 20"))
      yield* play.type(field, "8")
      yield* play.blur(field)
      yield* play.click(button("Change 8"))
      yield* play.type(field, "9")
      yield* play.press("Escape")
      yield* play.expect(button("Change 8")).toBeFocused()

      yield* play.click(button("Undo changes"))
      yield* play.expect(button("Change 20")).toExist()
      // The button is gone, and the focus is in the code.
      yield* play.expect(shown).toBeFocused()
    })
  )

  it.effect("takes only a number in the place of one", () =>
    Effect.gen(function* () {
      const { play } = yield* opened(fox)
      yield* play.click(button("Change 20"))
      yield* play.type(field, "12")
      yield* play.type(field, "12 steps")
      yield* play.expectIgnored()
      yield* play.type(field, "")
      yield* play.expectIgnored()
      yield* play.blur(field)
      yield* play.expect(button("Change 12")).toExist()
    })
  )

  it.effect("copies the code with the values that are in it", () =>
    Effect.gen(function* () {
      const copied: Array<string> = []
      vi.stubGlobal("navigator", { clipboard: { writeText: (text: string) => Promise.resolve(copied.push(text)) } })
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()))
      const { play } = yield* opened(fox)
      yield* play.click(button("Change 20"))
      yield* play.type(field, "8")
      yield* play.click(button("Copy the code"))
      assert.deepStrictEqual(copied, [String.replace(code.source, "20", "8")])
      yield* play.expect(Locator.className("copy-said")).toHaveText("Copied")
    })
  )

  it.effect("keeps a value in the line it is in when another version of the file has that line elsewhere", () =>
    Effect.gen(function* () {
      const { asked, play } = yield* opened({ ...fox, rows: [4, 5, 6, 7] })
      yield* play.click(button("Change 20"))
      yield* play.type(field, "8")
      yield* play.blur(field)
      const next = codeOf([["// A fox."], ...Array.map(code.lines, (line) => Array.map(line, ({ text }) => text))])
      play.root.setProps({
        ...fox,
        id: "next",
        code: next,
        settings: settingsIn(next.source),
        rows: [9, 4, 5, 6, 7]
      })
      yield* play.expect(button("Change 8")).toExist()
      yield* play.click(button("Run it"))
      assert.deepStrictEqual(asked, [{ id: "next", values: { "1:38": 8 } }])
    })
  )

  it.effect("folds the lines that aren't new, and has the focus in the code once they are there", () =>
    Effect.gen(function* () {
      const long = codeOf([...Array.makeBy(6, (line) => [`const a${line} = ${line}`]), ["const b = 1"]])
      const { play } = yield* opened({ ...fox, code: long, settings: [], lit: [6], folds: true })
      yield* play.expect(shown).toHaveText(/^5 lines as before ?const a5 = 5 const b = 1$/)
      yield* play.click(button("5 lines as before"))
      yield* play.expect(button("5 lines as before")).toBeAbsent()
      yield* play.expect(shown).toHaveText(/^const a0 = 0 const a1 = 1 /)
      yield* play.expect(shown).toBeFocused()
    })
  )

  it.effect("goes back to a moment of the run, and says what it did last by then", () =>
    Effect.gen(function* () {
      const { play } = yield* opened(fox)
      yield* play.expect(time).toHaveAttribute("aria-valuetext", "fox.png")
      yield* play.focus(time)
      yield* play.press("Home")
      yield* play.expect(time).toHaveAttribute("aria-valuetext", "the start")
      yield* play.expect(printed).toHaveText("")
      yield* play.press("End")
      yield* play.expect(printed).toHaveText("fox.pngIt saved fox.png.")
    })
  )
})

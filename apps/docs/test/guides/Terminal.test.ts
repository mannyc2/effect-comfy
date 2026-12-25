import { assert, layer, vi } from "@effect/vitest"
import { Array, Effect } from "effect"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Turn } from "../../src/guides/Guide.ts"
import { Terminal } from "../../src/guides/Terminal.ts"

const button = (name: string) => HtmlLocator.role("button", { name })

layer(TestHost.layer(), { buildPerTest: true })("the commands of a guide", (it) => {
  it.effect("are copied without the mark and what they printed, and a file with all its lines", () =>
    Effect.gen(function* () {
      const copied: Array<string> = []
      vi.stubGlobal("navigator", { clipboard: { writeText: (text: string) => Promise.resolve(copied.push(text)) } })
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()))
      const play = yield* HtmlPlay.make(Terminal, {
        turns: [
          Turn.cases.Asked.make({
            line: [{ text: "comfy", kind: "c" }, { text: " models --json" }],
            output: [[{ text: "[]" }]]
          }),
          Turn.cases.Opened.make({ file: "nodes.ts", lines: Array.map(["one", "two"], (text) => [{ text }]) })
        ]
      })
      yield* play.click(button("Copy the command"))
      // Only that one says so.
      yield* play.expect(Locator.attr("data-copy", "Copied")).toHaveCount(1)
      yield* play.click(button("Copy the lines"))
      assert.deepStrictEqual(copied, ["comfy models --json", "one\ntwo"])
    })
  )
})

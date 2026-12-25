import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"
import { linesOf } from "../../src/engine/tokens.ts"

const kindsIn = (source: string) =>
  Array.flatMap(linesOf(source, []), (line) =>
    Array.flatMap(line, ({ kind, text }) => (String.trim(text) === "" ? [] : [`${kind ?? "-"} ${String.trim(text)}`]))
  )

describe("linesOf", () => {
  it("takes a string in single quotes as one", () => {
    assert.deepStrictEqual(kindsIn(`a('say "hi')`), ["- a", "p (", `s 'say "hi'`, "p )"])
    assert.deepStrictEqual(kindsIn(`a('it\\'s "x"', "it's")`), [
      "- a",
      "p (",
      `s 'it\\'s "x"'`,
      "p ,",
      `s "it's"`,
      "p )"
    ])
  })

  it("loses nothing of a source that it can't cut", () => {
    for (const source of [`"open`, "don't ① 'open", "`"]) {
      const lines = linesOf(source, [])
      assert.strictEqual(
        Array.join(
          Array.flatMap(lines, (line) => Array.map(line, ({ text }) => text)),
          ""
        ),
        source
      )
    }
  })
})

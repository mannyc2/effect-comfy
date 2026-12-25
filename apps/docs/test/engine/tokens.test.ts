import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { linesOf } from "../../src/engine/tokens.ts"

describe("linesOf", () => {
  it("leaves out nothing of a string in single quotes with a double one in it", () => {
    const source = `Nodes.RegexReplace({\n  pattern: '"',\n  replace: ""\n})`
    const written = Array.join(
      Array.map(linesOf(source, []), (line) =>
        Array.join(
          Array.map(line, ({ text }) => text),
          ""
        )
      ),
      "\n"
    )
    assert.strictEqual(written, source)
  })
})

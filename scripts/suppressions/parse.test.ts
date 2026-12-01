import { assert, describe, it } from "@effect/vitest"
import { Array, Result } from "effect"
import { parse, suppressionsOf } from "./parse.ts"

// Each line a file might hold; the directives are in strings, so this file adds none to the ledger.
const lines = [
  "import { Effect } from 'effect'",
  "// oxlint-disable-next-line no-console -- the CLI prints its result",
  "",
  "console.log(1)",
  "/* oxlint-disable effect/no-throw -- a test of throw */",
  "  // @ts-expect-error the fixture is malformed on purpose"
]

const expected = [
  { file: "a.ts", line: 2, directive: "oxlint-disable-next-line no-console", reason: "the CLI prints its result" },
  { file: "a.ts", line: 5, directive: "oxlint-disable effect/no-throw", reason: "a test of throw" },
  { file: "a.ts", line: 6, directive: "@ts-expect-error", reason: "the fixture is malformed on purpose" }
]

// The reason a single line gives, or "not a directive".
const reasonOf = (text: string): string =>
  Result.match(parse("a.ts", 1, text), { onFailure: () => "not a directive", onSuccess: (s) => s.reason })

describe("suppressionsOf", () => {
  it("finds the same suppressions on the same lines whatever ends a line", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
      assert.deepStrictEqual(suppressionsOf("a.ts", Array.join(lines, ending)), expected)
    }
  })

  it("finds none in a file without directives", () => {
    assert.deepStrictEqual(suppressionsOf("a.ts", "const a = 1\r\nconst b = 2\r\n"), [])
  })
})

describe("parse", () => {
  it("gives an empty reason when there is none", () => {
    assert.strictEqual(reasonOf("// oxlint-disable-next-line no-console"), "")
    assert.strictEqual(reasonOf("// @ts-expect-error"), "")
  })

  it("keeps a reason that holds ' -- ' whole", () => {
    assert.strictEqual(reasonOf("// oxlint-disable-line no-console -- first -- second"), "first -- second")
  })

  it("drops the closing */ of a block comment", () => {
    assert.strictEqual(reasonOf("/* oxlint-disable no-console -- why */  "), "why")
  })

  it("skips a directive that is not at the start of a comment", () => {
    assert.strictEqual(reasonOf('const s = "// oxlint-disable no-console -- why"'), "not a directive")
  })
})

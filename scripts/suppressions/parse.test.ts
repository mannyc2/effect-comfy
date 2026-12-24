import { assert, describe, it } from "@effect/vitest"
import { Array, Result } from "effect"
import { suppressionsOf as read } from "./parse.ts"

const suppressionsOf = (file: string, text: string) => Result.getOrThrow(read(file, text))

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

const found = (text: string) =>
  Array.map(suppressionsOf("a.ts", text), ({ line, directive, reason }) => ({ line, directive, reason }))

const reasonsOf = (text: string): Array<string> => Array.map(suppressionsOf("a.ts", text), (s) => s.reason)

describe("suppressionsOf", () => {
  it("finds the same suppressions on the same lines whatever ends a line", () => {
    for (const ending of ["\n", "\r\n", "\r"]) {
      assert.deepStrictEqual(suppressionsOf("a.ts", Array.join(lines, ending)), expected)
    }
  })

  it("finds none in a file without directives", () => {
    assert.deepStrictEqual(suppressionsOf("a.ts", "const a = 1\r\nconst b = 2\r\n"), [])
  })

  it("fails for a file with a syntax error, of which the parser gives no comments", () => {
    assert.isTrue(Result.isFailure(read("a.ts", "// @ts-expect-error why\nconst a = ;")))
  })

  it("gives an empty reason when there is none", () => {
    assert.deepStrictEqual(reasonsOf("// oxlint-disable-next-line no-console"), [""])
    assert.deepStrictEqual(reasonsOf("// @ts-expect-error"), [""])
  })

  it("keeps a reason that holds ' -- ' whole", () => {
    assert.deepStrictEqual(reasonsOf("// oxlint-disable-line no-console -- first -- second"), ["first -- second"])
  })

  it("drops the closing */ of a block comment", () => {
    assert.deepStrictEqual(reasonsOf("/* oxlint-disable no-console -- why */  "), ["why"])
  })

  it("finds a directive in a comment after code on the same line", () => {
    assert.deepStrictEqual(found("const a = 1\nconsole.log(a) // oxlint-disable-line no-console"), [
      { line: 2, directive: "oxlint-disable-line no-console", reason: "" }
    ])
    assert.deepStrictEqual(found("call(1); /* eslint-disable-line no-console -- why */ call(2)"), [
      { line: 1, directive: "eslint-disable-line no-console", reason: "why" }
    ])
    assert.deepStrictEqual(found("const a = 1 // @ts-expect-error the next line is wrong"), [
      { line: 1, directive: "@ts-expect-error", reason: "the next line is wrong" }
    ])
  })

  it("skips what only looks like a directive: in a string, a template or a regular expression, or mid-comment", () => {
    assert.deepStrictEqual(found('const s = "// oxlint-disable no-console -- why"'), [])
    assert.deepStrictEqual(found("const s = '/* @ts-expect-error why */'"), [])
    assert.deepStrictEqual(found("const t = `${a}\n// oxlint-disable no-console -- why\n${`${b}`}`"), [])
    assert.deepStrictEqual(found("const r = /\\/\\/ oxlint-disable no-console -- why/u"), [])
    assert.deepStrictEqual(found("// see oxlint-disable-line in the docs\n/* and @ts-expect-error too */"), [])
  })

  it("reads past the strings, templates and regular expressions before a comment", () => {
    const after = [
      // A quote in a regular expression opens no string.
      `const r = /"/u // oxlint-disable-line no-console -- why`,
      // A slash after a value divides.
      "const q = a / b // oxlint-disable-line no-console -- why",
      "const q = (a) / b++ / c // oxlint-disable-line no-console -- why",
      // A backtick in a substitution's string ends nothing.
      'const t = `${"`"}` // oxlint-disable-line no-console -- why',
      // A comment in a substitution is a comment.
      "const t = `${/* oxlint-disable-line no-console -- why */ a}`",
      "const s = 'it\\'s' // oxlint-disable-line no-console -- why"
    ]
    for (const text of after) {
      assert.deepStrictEqual(reasonsOf(text), ["why"], text)
    }
  })

  it("reads each spelling oxlint honours, and no other", () => {
    for (const text of [
      "// eslint-disable-next-line no-console -- why",
      "// eslint-disable no-console -- why",
      "//oxlint-disable-line no-console -- why",
      "/*\n   oxlint-disable no-console -- why\n*/"
    ]) {
      assert.deepStrictEqual(reasonsOf(text), ["why"], text)
    }
    for (const text of [
      "/// oxlint-disable-next-line no-console -- why",
      "/** oxlint-disable-next-line no-console -- why */",
      "/*\n * oxlint-disable-next-line no-console -- why\n */",
      "// oxlint-disable-nextline no-console -- why"
    ]) {
      assert.deepStrictEqual(reasonsOf(text), [], text)
    }
  })

  it("reads each @ts-expect-error TypeScript honours, and no other", () => {
    for (const text of [
      "/// @ts-expect-error why",
      "//// @ts-expect-error why",
      "//@ts-expect-error why",
      "/** @ts-expect-error why */",
      "/*/ @ts-expect-error why */",
      "/*\n * @ts-expect-error why */"
    ]) {
      assert.deepStrictEqual(reasonsOf(text), ["why"], text)
    }
    for (const text of [
      "//* @ts-expect-error why",
      "/* * @ts-expect-error why */",
      "/* @ts-expect-error why\n */",
      "/**\n * @ts-expect-error why\n */"
    ]) {
      assert.deepStrictEqual(reasonsOf(text), [], text)
    }
  })

  it("reads a block comment across its lines, and stops at its end", () => {
    assert.deepStrictEqual(found("/* @ts-expect-error the test passes a bad value */ call(1)"), [
      { line: 1, directive: "@ts-expect-error", reason: "the test passes a bad value" }
    ])
    assert.deepStrictEqual(found("/* oxlint-disable no-console -- the reason\n   goes on */"), [
      { line: 1, directive: "oxlint-disable no-console", reason: "the reason goes on" }
    ])
    assert.deepStrictEqual(found("/* oxlint-disable no-console, no-debugger\n   -- the reason */"), [
      { line: 1, directive: "oxlint-disable no-console, no-debugger", reason: "the reason" }
    ])
    assert.deepStrictEqual(found("/* oxlint-disable no-console -- the reason\n * goes on after a star\n */"), [
      { line: 1, directive: "oxlint-disable no-console", reason: "the reason goes on after a star" }
    ])
    assert.deepStrictEqual(found("/*\n   oxlint-disable no-console -- why\n*/"), [
      { line: 2, directive: "oxlint-disable no-console", reason: "why" }
    ])
    assert.deepStrictEqual(found("/* first\r\n   @ts-expect-error on the last line */"), [
      { line: 2, directive: "@ts-expect-error", reason: "on the last line" }
    ])
  })

  it("ends a line comment at U+2028 and U+2029, though oxlint does not count them as lines", () => {
    assert.deepStrictEqual(found("// oxlint-disable-next-line no-console -- why\u2028console.log(1)"), [
      { line: 1, directive: "oxlint-disable-next-line no-console", reason: "why" }
    ])
    assert.deepStrictEqual(found("const a = '\u2029'\u2028// @ts-expect-error why\u2029\nconst b = 1"), [
      { line: 1, directive: "@ts-expect-error", reason: "why" }
    ])
  })
})

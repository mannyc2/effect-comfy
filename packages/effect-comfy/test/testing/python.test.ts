import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import * as Python from "../../src/testing/internal/python.ts"

// Written out by hand, so that no escape in this file reads as the character it names.
const backslash = "\\"

describe("python", () => {
  it("writes repr() of what JSON holds as Python does", () => {
    const cases: ReadonlyArray<readonly [value: unknown, repr: string]> = [
      [null, "None"],
      [true, "True"],
      [false, "False"],
      [42, "42"],
      [-7, "-7"],
      [0.1, "0.1"],
      [-2.5, "-2.5"],
      [1e-4, "0.0001"],
      [1.5e-5, "1.5e-05"],
      [1e16, "1e+16"],
      [1.25e100, "1.25e+100"],
      [-0, "-0.0"],
      [Number.NaN, "nan"],
      [Number.POSITIVE_INFINITY, "inf"],
      [Number.NEGATIVE_INFINITY, "-inf"],
      ["plain", "'plain'"],
      ["it's", `"it's"`],
      ['say "hi"', `'say "hi"'`],
      [`it's "both"`, `'it${backslash}'s "both"'`],
      [`a${backslash}b`, `'a${backslash}${backslash}b'`],
      ["tab\tline\nreturn\r", `'tab${backslash}tline${backslash}nreturn${backslash}r'`],
      ["\u{7}\u{7f}", `'${backslash}x07${backslash}x7f'`],
      ["\u{a0}\u{200b}\u{e000}\u{f0000}", `'${backslash}xa0${backslash}u200b${backslash}ue000${backslash}U000f0000'`],
      ["\u{d800}", `'${backslash}ud800'`],
      ["é \u{1f600}", "'é \u{1f600}'"],
      [[], "[]"],
      [["a", 1, null, [true]], "['a', 1, None, [True]]"],
      [{}, "{}"],
      [{ a: 1.5, "b'": ["c"] }, `{'a': 1.5, "b'": ['c']}`]
    ]
    assert.deepStrictEqual(
      Array.map(cases, ([value]) => Python.repr(value)),
      Array.map(cases, ([, repr]) => repr)
    )
  })

  it("writes json.dumps() of what JSON holds as Python does, with its separators and ASCII escapes", () => {
    // Each expected text is what CPython's json.dumps wrote for the value.
    const b = backslash
    const value = {
      tags: ["a", 1.5, null, true, false],
      id: `q"${b}\n\t\b\f\r\u{1}\u{7f}\u{e9}\u{1f600}`,
      n: [1e-7, 1e16, 0.1, 12, -3.25, {}],
      empty: []
    }
    assert.strictEqual(
      Python.jsonDumps(value),
      `{"tags": ["a", 1.5, null, true, false], "id": "q${b}"${b}${b}${b}n${b}t${b}b${b}f${b}r${b}u0001${b}u007f${b}u00e9${b}ud83d${b}ude00", "n": [1e-07, 1e+16, 0.1, 12, -3.25, {}], "empty": []}`
    )
    assert.strictEqual(Python.jsonDumps("\u{d800}x"), `"${b}ud800x"`)
    assert.deepStrictEqual(
      Array.map([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY], (number) => Python.jsonDumps(number)),
      ["NaN", "Infinity", "-Infinity"]
    )
  })

  it("writes str() as repr() but for a str, which it leaves as it is", () => {
    assert.deepStrictEqual(
      Array.map(["it's", null, 1.5, ["x"]], (value) => Python.str(value)),
      ["it's", "None", "1.5", "['x']"]
    )
  })

  // Each expected text is what CPython gave for the value.
  it("quotes text for a query as urllib.parse.quote does with no safe characters", () => {
    const cases: ReadonlyArray<readonly [text: string, quoted: string]> = [
      ["cat.png", "cat.png"],
      ["a b/c&d=\u{e9}", "a%20b%2Fc%26d%3D%C3%A9"],
      ["_.-~", "_.-~"],
      ["100%\u{4e2d}\u{1f600}", "100%25%E4%B8%AD%F0%9F%98%80"]
    ]
    assert.deepStrictEqual(
      Array.map(cases, ([text]) => Python.quote(text)),
      Array.map(cases, ([, quoted]) => quoted)
    )
  })

  it("splits off an extension as os.path.splitext does", () => {
    const cases: ReadonlyArray<readonly [name: string, root: string, extension: string]> = [
      ["a.tar.gz", "a.tar", ".gz"],
      ["noext", "noext", ""],
      [".bashrc", ".bashrc", ""],
      ["..x", "..x", ""],
      ["...", "...", ""],
      ["a.", "a", "."],
      ["a..b", "a.", ".b"],
      ["dir.v1/file", "dir.v1/file", ""],
      ["x/.y.png", "x/.y", ".png"],
      ["x/.y", "x/.y", ""]
    ]
    assert.deepStrictEqual(
      Array.map(cases, ([name]) => Python.splitext(name)),
      Array.map(cases, ([, root, extension]) => [root, extension] as const)
    )
  })

  it("writes a time as datetime.isoformat does, its microseconds only when there are any", () => {
    assert.deepStrictEqual(
      Array.map([0, 1, 1_000_000, 1_790_000_000_123_456, 1_790_000_000_000_500], (micros) => Python.isoformat(micros)),
      [
        "1970-01-01T00:00:00",
        "1970-01-01T00:00:00.000001",
        "1970-01-01T00:00:01",
        "2026-09-21T14:13:20.123456",
        "2026-09-21T14:13:20.000500"
      ]
    )
  })
})

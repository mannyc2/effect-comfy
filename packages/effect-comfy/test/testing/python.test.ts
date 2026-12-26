/** The fake's stand-ins for what ComfyUI does with Python. Each expected value is what CPython gave. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Order, String } from "effect"
import * as Python from "../../src/testing/internal/python.ts"

// Written out by hand, so that no escape in this file reads as the character it names.
const b = "\\"

describe("repr()", () => {
  it.each<readonly [value: unknown, repr: string]>([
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
    [`it's "both"`, `'it${b}'s "both"'`],
    [`a${b}b`, `'a${b}${b}b'`],
    ["tab\tline\nreturn\r", `'tab${b}tline${b}nreturn${b}r'`],
    ["\u{7}\u{7f}", `'${b}x07${b}x7f'`],
    ["\u{a0}\u{200b}\u{e000}\u{f0000}", `'${b}xa0${b}u200b${b}ue000${b}U000f0000'`],
    ["\u{d800}", `'${b}ud800'`],
    ["é \u{1f600}", "'é \u{1f600}'"],
    [[], "[]"],
    [["a", 1, null, [true]], "['a', 1, None, [True]]"],
    [{}, "{}"],
    [{ a: 1.5, "b'": ["c"] }, `{'a': 1.5, "b'": ['c']}`]
  ])("of %j", (value, repr) => {
    assert.strictEqual(Python.repr(value), repr)
    // `str()` leaves text as it is, and writes anything else as `repr()` does.
    assert.strictEqual(Python.str(value), String.isString(value) ? value : repr)
  })
})

describe("json.dumps()", () => {
  it.each<readonly [value: unknown, written: string]>([
    [{ tags: ["a", 1.5, null, true, false], empty: [] }, '{"tags": ["a", 1.5, null, true, false], "empty": []}'],
    [`q"${b}\n\t\b\f\r`, `"q${b}"${b}${b}${b}n${b}t${b}b${b}f${b}r"`],
    ["\u{1}\u{7f}\u{e9}\u{1f600}\u{d800}", `"${b}u0001${b}u007f${b}u00e9${b}ud83d${b}ude00${b}ud800"`],
    [[1e-7, 1e16, 0.1, 12, -3.25, {}], "[1e-07, 1e+16, 0.1, 12, -3.25, {}]"],
    [[Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY], "[NaN, Infinity, -Infinity]"]
  ])("of %j", (value, written) => {
    assert.strictEqual(Python.jsonDumps(value), written)
  })
})

const zeros = (count: number) => String.repeat("0", count)

describe("int()", () => {
  it.each<readonly [text: string, value: number]>([
    [" 1 ", 1],
    ["+1", 1],
    ["-3", -3],
    ["1_0", 10],
    // Digits of any script: Arabic-Indic, fullwidth, and double-struck, whose run of ten follows four others.
    ["\u0661", 1],
    ["\uff12", 2],
    ["\u{1d7d9}", 1],
    // The whitespace it strips: an em space and U+0085.
    ["\u2003 1\u0085", 1],
    [`${zeros(4299)}1`, 1]
  ])("of %j", (text, value) => {
    assert.deepStrictEqual(Python.int(text), Option.some(value))
  })

  it("of more than a number can hold is the largest safe one here", () => {
    assert.deepStrictEqual(Python.int("99999999999999999999"), Option.some(Number.MAX_SAFE_INTEGER))
  })

  it.each([
    "abc",
    "0x10",
    "1e3",
    "1.5",
    "",
    "1__0",
    "_1",
    "1_",
    "- 1",
    // U+FEFF, which JavaScript's `\s` takes for a space and Python does not,
    // and U+001C, which `str.isspace` takes but `int()` does not strip.
    "\ufeff1",
    "\u001c1",
    // One digit past the 4300 Python converts.
    `${zeros(4300)}1`
  ])("raises on %j", (text) => {
    assert.deepStrictEqual(Python.int(text), Option.none())
  })
})

describe("float()", () => {
  it.each<readonly [value: unknown, float: number]>([
    [" 1_0.5e1 ", 105],
    ["\u0661.\u0665", 1.5],
    ["-3", -3],
    [".5", 0.5],
    ["5.", 5],
    ["1e400", Number.POSITIVE_INFINITY],
    ["-inf", Number.NEGATIVE_INFINITY],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["NaN", Number.NaN],
    [true, 1],
    [false, 0],
    [2.5, 2.5]
  ])("of %j", (value, float) => {
    assert.deepStrictEqual(Python.float(value), Option.some(float))
  })

  it.each<unknown>(["abc", "1__0", "0x10", "", "1e", ".", null, [1], {}])("raises on %j", (value) => {
    assert.deepStrictEqual(Python.float(value), Option.none())
  })
})

describe("bool()", () => {
  it.each<readonly [value: unknown, truth: boolean]>([
    [null, false],
    [false, false],
    [0, false],
    ["", false],
    [[], false],
    [{}, false],
    [true, true],
    [-1, true],
    ["0", true],
    [" ", true],
    [[0], true],
    [{ a: null }, true]
  ])("of %j is %s", (value, truth) => {
    assert.strictEqual(Python.truthy(value), truth)
  })
})

describe("heapq", () => {
  const empty: Python.Heap<number> = { items: [], lessThan: (a, other) => a < other }
  const heap = Array.reduce([5, 3, 8, 1, 9, 2, 7], empty, (items, item) => Python.push(items, item))

  it("keeps its list as heappush, heappop and heapify leave it", () => {
    assert.deepStrictEqual(heap.items, [1, 3, 2, 5, 9, 8, 7])
    assert.deepStrictEqual(
      Option.map(Python.pop(heap), ([least, rest]) => [least, rest.items]),
      Option.some([1, [2, 3, 7, 5, 9, 8]])
    )
    assert.deepStrictEqual(Python.removeFirst(heap, (item) => item === 3).items, [1, 2, 5, 9, 8, 7])
    assert.deepStrictEqual(Python.removeFirst(heap, (item) => item === 1).items, [2, 3, 5, 9, 8, 7])
    assert.strictEqual(
      Python.removeFirst(heap, (item) => item === 4),
      heap
    )
  })

  it("has no least item when it is empty", () => {
    assert.deepStrictEqual(Python.pop(empty), Option.none())
  })
})

describe("text and paths", () => {
  it.each([
    ["cat.png", "cat.png"],
    ["a b/c&d=\u{e9}", "a%20b%2Fc%26d%3D%C3%A9"],
    ["_.-~", "_.-~"],
    ["100%\u{4e2d}\u{1f600}", "100%25%E4%B8%AD%F0%9F%98%80"]
  ])("%j is quoted for a query, and back", (text, quoted) => {
    assert.strictEqual(Python.quote(text), quoted)
    assert.strictEqual(Python.unquote(quoted), text)
  })

  it.each<readonly [name: string, root: string, extension: string]>([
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
  ])("os.path.splitext(%j)", (name, root, extension) => {
    assert.deepStrictEqual(Python.splitext(name), [root, extension])
  })

  it("is sorted by code point, so what is past U+FFFF comes last", () => {
    const sorted = ["Zebra", "cat", "\u{e000}", "\u{1f600}"]
    assert.deepStrictEqual(Array.sort(Array.reverse(sorted), Python.strOrder), sorted)
    assert.notDeepEqual(Array.sort(sorted, Order.String), sorted)
  })

  it.each([
    [0, "1970-01-01T00:00:00"],
    [1, "1970-01-01T00:00:00.000001"],
    [1_000_000, "1970-01-01T00:00:01"],
    [1_790_000_000_123_456, "2026-09-21T14:13:20.123456"],
    [1_790_000_000_000_500, "2026-09-21T14:13:20.000500"]
  ])("%i microseconds are written by datetime.isoformat()", (micros, written) => {
    assert.strictEqual(Python.isoformat(micros), written)
  })
})

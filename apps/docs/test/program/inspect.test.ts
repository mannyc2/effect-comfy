import { assert, describe, it } from "@effect/vitest"
import { Array, DateTime, Option, Record, String } from "effect"
import { format } from "node:util"

import { inspect } from "../../src/program/inspect.ts"

class Point {
  readonly x = 1
  readonly y = 2
}
class Named extends Point {}

const numbers = (length: number): ReadonlyArray<number> => Array.makeBy(length, (index) => index * 7)
const x = (count: number): string => String.repeat("x", count)
/** An object that is `length` characters long on one line. */
const wide = (length: number) => ({ text: x(length - 12) })

/** The tests run in Node, whose own answer each of these is held against. */
const values: Readonly<Record<string, ReadonlyArray<unknown>>> = {
  "a value without an inside": [
    "a fox",
    1.5,
    -0,
    12n,
    true,
    null,
    undefined,
    Symbol("a"),
    DateTime.toDateUtc(DateTime.makeUnsafe(0))
  ],
  "nothing in it": [
    [],
    {},
    new Map(),
    new Set(),
    new Uint8Array(0),
    { a: { b: { c: {}, d: [], e: { f: 1 }, g: [1] } } }
  ],
  "a short list": [[1, 2, 3], ["a", "b"], ["4", 0], [1, undefined, null], numbers(6)],
  "a list in columns": [
    numbers(7),
    numbers(20),
    numbers(64),
    [-1, -200, 3, 4, 5, 6, 7, 8],
    [1, "two", 3, 4, 5, 6, 7, 8, true],
    ["one", "two", "three", "four", "five", "six", "seven"],
    { sizes: numbers(30) }
  ],
  "more than a hundred": [numbers(101), numbers(120), new Set(numbers(120)), new Uint8Array(300)],
  "a list too wide for one line": [
    ["dreamshaper_8.safetensors", "flux1-schnell-fp8.safetensors", "sd_xl_base_1.0.safetensors"],
    [x(30), x(31), x(32)]
  ],
  "a width near the limit": [
    ...Array.map([70, 71, 72, 73, 74, 75, 76, 77, 78, 80], (length) => wide(length)),
    { text: x(20), more: x(29) },
    { text: x(20), more: x(30) },
    { text: x(20), more: x(31) },
    { in: wide(66) },
    { in: wide(68) },
    { in: wide(70) }
  ],
  "a depth": [
    { a: { b: { c: 1 } } },
    { a: { b: { c: { d: 1 } } } },
    [[[[1]]]],
    { a: [1, [2, [3, [4]]]] },
    { one: { a: 1 }, two: { b: 2 } }
  ],
  "quotes and letters that need a sign": [
    { a: "it's", b: 'say "hi"', c: `it's "both"`, d: "a\nb", e: "tab\t" },
    { a: 'it\'s `a` "b"' },
    { a: 'it\'s ${a} "b"' },
    { text: "\u{1b}[31mred\u{7f}\\ back" }
  ],
  "a long text": [
    { text: "a lighthouse on a cliff in a storm, lightning, night, and more words than one line has room for" },
    { text: "one line of a text that is long\nand another of the same text\nand one more line of it, the last" }
  ],
  keys: [{ "a-b": 1, "1": 2, _c: 3, $d: 4 }, { a: undefined, b: null }, Object.assign(Object.create(null), { a: 1 })],
  "a class, a function": [new Point(), { at: new Point() }, () => 1, function named() {}, Point, Named],
  "bytes, a map, a set": [new Uint8Array([1, 2, 3]), new Uint8Array(20), new Map([["a", { b: 1 }]]), new Set([1, 2])],
  "a value with a form of its own": [Option.some(1), Option.none(), { a: Option.some({ b: 1 }) }],
  "what ComfyUI answers": [
    { images: [{ filename: "a.png", subfolder: "", type: "output" }] },
    [
      { filename: "a.png", subfolder: "", type: "output" },
      { filename: "b.png", subfolder: "", type: "output" }
    ],
    {
      system: { os: "linux", python_version: "3.12.16", comfyui_version: "0.48.0" },
      devices: [{ name: "cuda:0", type: "cuda", vram_total: 25_757_220_864 }]
    }
  ]
}

describe("inspect", () => {
  for (const [what, each] of Record.toEntries(values)) {
    it(`shows ${what} as Node does`, () => {
      assert.deepStrictEqual(
        Array.map(each, (value) => inspect(value)),
        Array.map(each, (value) => format(value))
      )
    })
  }

  it("says an error's name and message, without a trace of files that no reader has", () => {
    // oxlint-disable-next-line effect/noNewError -- a program can print one
    assert.strictEqual(inspect(new TypeError("no such node")), "TypeError: no such node")
  })
})

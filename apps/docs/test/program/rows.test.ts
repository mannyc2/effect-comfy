import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"

import type { Code } from "../../src/data/Doc.ts"
import { keyOf, settingsIn, written } from "../../src/program/forPage.ts"
import { Output } from "../../src/program/Output.ts"
import { flat, lastOf, placed, type Printed, saidOf, sourceWith, stretchesOf, telling } from "../../src/program/rows.ts"

const { Printed: Print, Saved } = Output.cases
/** What a line printed at these times. */
const prints = (...times: ReadonlyArray<number>): ReadonlyArray<Printed> =>
  Array.map(times, (at) => Print.make({ at, line: 0, text: `at ${at}` }))

const folded = (count: number, lit: ReadonlyArray<number>, unfolded: ReadonlyArray<number> = []) =>
  Array.map(stretchesOf(count, lit, unfolded), ({ from, isFolded, to }) => [from, to, isFolded ? "folded" : "shown"])
const save = (path: string, text: string) => Saved.make({ at: 0, path, text })

describe("stretchesOf", () => {
  it("shows the new lines with one around them, and folds the rest", () => {
    assert.deepStrictEqual(folded(12, [5, 6]), [
      [0, 3, "folded"],
      [4, 7, "shown"],
      [8, 11, "folded"]
    ])
  })

  it("folds nothing that is shorter than a fold is worth, or that someone unfolded", () => {
    assert.deepStrictEqual(folded(9, [1, 5]), [
      [0, 2, "shown"],
      [3, 3, "shown"],
      [4, 6, "shown"],
      [7, 8, "shown"]
    ])
    assert.deepStrictEqual(folded(12, [5, 6], [8]), [
      [0, 3, "folded"],
      [4, 7, "shown"],
      [8, 11, "shown"]
    ])
  })

  it("has each line once, whichever are new", () => {
    for (const lit of [[], [0], [11], [0, 11], [3, 4, 9], Array.range(0, 11)]) {
      const lines = Array.flatMap(stretchesOf(12, lit, []), ({ from, to }) => Array.range(from, to))
      assert.deepStrictEqual(lines, Array.range(0, 11))
    }
  })
})

describe("telling", () => {
  const source = 'import { Effect } from "effect"\nimport {\n  A\n} from "a"\n\nconst a = A.make()\nconst b = 2'

  it("looks at what is new in the program before its imports", () => {
    assert.deepStrictEqual(telling(source, [0, 2, 5]), [5])
  })

  it("looks at the imports when nothing else is new", () => {
    assert.deepStrictEqual(telling(source, [0, 2]), [0, 2])
  })
})

describe("saidOf", () => {
  it("keeps room for what is still to come, so that the lines below stay", () => {
    assert.deepStrictEqual(saidOf([], prints(1, 2)), { all: [], times: undefined, room: 2 })
    assert.deepStrictEqual(saidOf(prints(1), prints(1, 2)), { all: prints(1), times: undefined, room: 1 })
    assert.deepStrictEqual(saidOf(prints(1, 2), prints(1, 2)), { all: prints(1, 2), times: undefined, room: 0 })
  })

  it("shows a line that says the same thing anew by its last print, and how often it did", () => {
    const steps = prints(0, 100, 200, 300, 400)
    assert.deepStrictEqual(saidOf(Array.take(steps, 2), steps), { all: prints(100), times: 2, room: 0 })
    assert.deepStrictEqual(saidOf(steps, steps), { all: prints(400), times: 5, room: 0 })
    assert.deepStrictEqual(saidOf([], steps), { all: [], times: undefined, room: 1 })
  })

  it("shows all of a list that is printed at once", () => {
    const list = prints(10, 10, 11, 11, 12)
    assert.deepStrictEqual(saidOf(list, list), { all: list, times: undefined, room: 0 })
  })
})

describe("what a file and a print are shown as", () => {
  it("is the last of each file", () => {
    assert.deepStrictEqual(lastOf([save("a", "1"), save("b", "1"), save("a", "2")]), [save("b", "1"), save("a", "2")])
  })

  it("is one line at the end of a line", () => {
    assert.strictEqual(flat("{\n  a: 1,\n  b: [ 2 ]\n}"), "{ a: 1, b: [ 2 ] }")
  })
})

describe("sourceWith", () => {
  const source = 'const asked = { text: "a fox", steps: 20 }\nrun(asked)'
  const tokens = ["const asked = { text: ", '"a fox"', ", steps: ", "20", " }"]
  const code: Code = { source, lines: [Array.map(tokens, (text) => ({ text })), [{ text: "run(asked)" }]] }
  const settings = settingsIn(source)

  it("is the code with the values that a reader put in it", () => {
    const values = { [keyOf(0, 22)]: 'a "red" boat', [keyOf(0, 38)]: 8 }
    assert.strictEqual(
      sourceWith(code, settings, values),
      'const asked = { text: "a \\"red\\" boat", steps: 8 }\nrun(asked)'
    )
  })

  it("is the code as it is for values of another version of it", () => {
    assert.strictEqual(sourceWith(code, settings, {}), source)
    assert.strictEqual(sourceWith(code, settings, { [keyOf(7, 1)]: "x" }), source)
  })

  it("places each token where a setting looks for it", () => {
    const at = Array.map(placed(code.lines[0] ?? []), ({ column, token }) => [column, token.text])
    assert.deepStrictEqual(at, [
      [0, "const asked = { text: "],
      [22, '"a fox"'],
      [29, ", steps: "],
      [38, "20"],
      [40, " }"]
    ])
    assert.deepStrictEqual(
      Array.map(settings, ({ column, value }) => [column, written(value)]),
      [
        [22, '"a fox"'],
        [38, "20"]
      ]
    )
  })
})

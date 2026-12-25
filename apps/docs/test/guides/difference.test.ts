import { assert, describe, it } from "@effect/vitest"
import { Array, String } from "effect"

import { common, versionsOf } from "../../scripts/guides/difference.ts"

const lines = (text: string) => String.split(text, "|")

/** Each version by its new lines, and by which line each is. */
const versions = (...files: ReadonlyArray<string>) =>
  Array.map(versionsOf(Array.map(files, (file) => lines(file))), ({ lit, rows }, index) => ({
    lit: Array.map(lit, (place) => lines(files[index] ?? "")[place]),
    rows
  }))

describe("the lines that two versions share", () => {
  it("are the longest run of them, in order", () => {
    assert.deepStrictEqual(common(lines("a|b|c|d"), lines("b|x|a|c|d")), [
      [1, 0],
      [2, 3],
      [3, 4]
    ])
    assert.deepStrictEqual(common(lines("a|b"), lines("c")), [])
    assert.deepStrictEqual(common([], lines("a")), [])
  })
})

describe("the versions of a file", () => {
  it("have nothing new at first", () => {
    assert.deepStrictEqual(versions("a|b"), [{ lit: [], rows: [0, 1] }])
  })

  it("light what the one before doesn't have, and number the lines that stay as they were", () => {
    assert.deepStrictEqual(versions("a|b|c", "a|x|b|y"), [
      { lit: [], rows: [0, 1, 2] },
      { lit: ["x", "y"], rows: [0, 3, 1, 4] }
    ])
  })

  it("compare with the version that is most like it, for a step that goes back to an earlier one", () => {
    const [, , third] = versions("a|b|c", "a|p|q|r|c", "a|b|z|c")
    assert.deepStrictEqual(third?.lit, ["z"])
  })

  it("light an empty line only after another new one", () => {
    const [, second] = versions("a|b", "a||b|new||c")
    assert.deepStrictEqual(second?.lit, ["new", "", "c"])
  })

  it("give no number to two lines", () => {
    const all = versions("a|a|b", "a|b|a|a", "b|a", "a|a|a|b")
    for (const { rows } of all) {
      assert.deepStrictEqual(Array.dedupe(rows), rows)
    }
  })
})

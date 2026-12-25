import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { type Changes, none } from "../../src/engine/changes.ts"
import { type Made, madeWith } from "../../src/run/Run.ts"

const made = (href: string, changes: Changes): Made => ({
  changes,
  href,
  by: "recipe",
  took: null,
  kept: 0,
  file: null
})
const all = [made("first", { "31": { steps: 8, cfg: 2 }, "6": { text: "a cat" } }), made("bare", none)]
const found = (changes: Changes) => Option.getOrNull(Option.map(madeWith(all, changes), ({ href }) => href))

describe("the picture for some values", () => {
  it("is found in whatever order someone set them", () => {
    assert.strictEqual(found({ "6": { text: "a cat" }, "31": { cfg: 2, steps: 8 } }), "first")
    assert.strictEqual(found({}), "bare")
  })

  it("is not that of others", () => {
    assert.isNull(found({ "31": { steps: 8 } }))
    assert.isNull(found({ "31": { steps: 9, cfg: 2 }, "6": { text: "a cat" } }))
  })
})

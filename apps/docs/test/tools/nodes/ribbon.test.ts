import { assert, describe, it } from "@effect/vitest"
import { unsaid } from "../../../src/tools/nodes/Ribbon.ts"

describe("what a bar of values has no room for", () => {
  it("is said under it, down to what the page has only the number of", () => {
    const values = [
      { value: "euler", count: 80 },
      { value: "heun", count: 3 }
    ]
    assert.strictEqual(unsaid({ set: 95, values }), "And heun 3 times and something else 12 times.")
  })

  it("is nothing where every value has its name and its number in the bar", () => {
    assert.isUndefined(unsaid({ set: 10, values: [{ value: 20, count: 10 }] }))
  })
})

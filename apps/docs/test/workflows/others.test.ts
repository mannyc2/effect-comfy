import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { othersName } from "../../src/workflows/Surface.ts"

/** Of workflows that take so many seconds, next to one that takes ten. */
const named = (...seconds: ReadonlyArray<number>) =>
  othersName(
    Array.map(seconds, (each) => ({ seconds: each })),
    { seconds: 10 }
  )

describe("what the workflows next to an answer are called", () => {
  it("says only what is there", () => {
    assert.strictEqual(named(4, 6), "Quicker options")
    assert.strictEqual(named(12), "Slower options")
    assert.strictEqual(named(4, 12), "Quicker and slower options")
    assert.strictEqual(named(10), "Other options")
  })
})

import { assert, describe, it } from "@effect/vitest"
import { shortRange, spokenRange } from "../../src/data/Time.ts"

describe("a time between two others", () => {
  it.each([
    [6.1, 20.4, "6 to 20 seconds"],
    [2.04, 6.8, "2 to 7 seconds"],
    [0.2, 0.7, "less than a second"],
    [0.4, 1.4, "1 to 1.5 seconds"],
    [38, 126, "40 seconds to 2 minutes"],
    [55, 184, "1 to 3 minutes"],
    [174, 582, "3 to 10 minutes"],
    [1730, 5760, "30 minutes to 1.5 hours"],
    [7.9, 8.2, "about 8 seconds"],
    [1, 1.01, "about 1 second"],
    [7200, 24_000, "2 to 7 hours"],
    [90_000, 900_000, "25 to 250 hours"]
  ])("%d to %d is %s", (low, high, words) => {
    assert.strictEqual(spokenRange(low, high), words)
  })

  it("is shorter beside a picture", () => {
    assert.strictEqual(shortRange(6.1, 20.4), "6 to 20\u{a0}s")
    assert.strictEqual(shortRange(38, 126), "40\u{a0}s to 2\u{a0}min")
  })
})

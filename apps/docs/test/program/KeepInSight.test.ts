import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"

import { wayTo } from "../../src/program/KeepInSight.ts"

/** Lines of code, 20 high, that begin at these places. */
const lines = (tops: ReadonlyArray<number>, named: ReadonlyArray<number> = []) =>
  Array.map(tops, (top) => ({ top, bottom: top + 20, isNamed: Array.contains(named, top) }))

describe("wayTo", () => {
  it("stays when the lines are in sight, or there are none", () => {
    assert.strictEqual(wayTo([], 400), 0)
    assert.strictEqual(wayTo(lines([100, 300]), 400), 0)
  })

  it("goes just far enough to have them in sight with a line around them", () => {
    assert.strictEqual(wayTo(lines([380, 500]), 400), 150)
    assert.strictEqual(wayTo(lines([-200, -100]), 400), -230)
  })

  it("goes to the lines that the words name when not all have room", () => {
    assert.strictEqual(wayTo(lines([0, 20, 40, 800, 1600], [800]), 400), 770)
  })

  it("goes to as many as fit when none is named, and to the first of places as good", () => {
    assert.strictEqual(wayTo(lines([0, 600, 620, 640, 1600]), 400), 570)
    assert.strictEqual(wayTo(lines([100, 120, 1000, 1020]), 400), 70)
  })
})

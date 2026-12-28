import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { outlineOf } from "../../src/picture/outline.ts"
import { matte } from "./made.ts"

const inside = (x: number, y: number, left: number, right: number) => x >= left && x < right && y >= left && y < right

describe("outlineOf", () => {
  it("goes round a part once, in the photo's pixels", () => {
    const [line, ...rest] = outlineOf(
      matte(40, 40, (x, y) => (inside(x, y, 10, 30) ? 1 : 0)),
      2
    )
    assert.lengthOf(rest, 0)
    const across = Array.filter(line!, (_, i) => i % 2 === 0)
    assert.closeTo(Math.min(...across), 20, 1.5)
    assert.closeTo(Math.max(...across), 60, 1.5)
  })

  it("goes round a hole too", () => {
    const ring = matte(40, 40, (x, y) => (inside(x, y, 8, 32) && !inside(x, y, 16, 24) ? 1 : 0))
    assert.lengthOf(outlineOf(ring, 1), 2)
  })
})

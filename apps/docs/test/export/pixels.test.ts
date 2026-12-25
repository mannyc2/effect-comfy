import { assert, it } from "@effect/vitest"
import { pixelsOf } from "../../src/export/pixels.ts"

it("gives a PNG the pixels that were asked for, or as many as a canvas can have", () => {
  assert.deepStrictEqual(pixelsOf({ width: 1200, height: 630 }, 2), { width: 2400, height: 1260 })
  // One side at its longest.
  assert.deepStrictEqual(pixelsOf({ width: 5000, height: 500 }, 3), { width: 8000, height: 800 })
  // And all of it.
  assert.deepStrictEqual(pixelsOf({ width: 3000, height: 3000 }, 2), { width: 4000, height: 4000 })
})

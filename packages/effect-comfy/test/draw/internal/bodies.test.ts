import { assert, describe, it } from "@effect/vitest"
import { lighter } from "../../../src/draw/internal/bodies.ts"

describe("lighter", () => {
  it("adds to the lightness of a color and keeps its hue", () => {
    assert.strictEqual(lighter("#204060", 0), "#204060")
    assert.strictEqual(lighter("#204060", 0.25), "#4080bf")
    assert.strictEqual(lighter("#333333", 0.5), "#b3b3b3")
  })

  it("ends at white and at black, however much a theme asks for", () => {
    assert.strictEqual(lighter("#204060", 0.9), "#ffffff")
    assert.strictEqual(lighter("#204060", 1e300), "#ffffff")
    assert.strictEqual(lighter("#204060", -7), "#000000")
  })

  it("leaves what is no color as it is", () => {
    assert.strictEqual(lighter("no color", 0.5), "no color")
  })
})

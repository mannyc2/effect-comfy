import { assert, describe, it } from "@effect/vitest"
import { beside, carry, type Frame, roomBeside, within } from "../../src/page/Stage.ts"

// A photo that fills a canvas half as large as it is, looked at from its middle.
const frame: Frame = {
  stage: { width: 600, height: 400 },
  photo: { width: 1200, height: 800 },
  first: { x: 600, y: 400, zoom: 0.5 }
}

describe("within", () => {
  it("leaves the photo as it was at first at its smallest, and stops at its edges closer up", () => {
    assert.deepStrictEqual(within(frame, { x: 900, y: 100, zoom: 0.5 }), frame.first)
    assert.deepStrictEqual(within(frame, { x: 900, y: 100, zoom: 0.2 }), frame.first)
    assert.deepStrictEqual(within(frame, { x: 5000, y: -50, zoom: 1 }), { x: 900, y: 200, zoom: 1 })
  })

  it("keeps the photo in the middle where it is smaller than the canvas", () => {
    const tall: Frame = { ...frame, photo: { width: 400, height: 800 }, first: { x: 200, y: 400, zoom: 0.5 } }
    assert.deepStrictEqual(within(tall, { x: 10, y: 10, zoom: 1 }), { x: 200, y: 200, zoom: 1 })
  })
})

describe("carry", () => {
  it("enlarges the photo around the point between two fingers", () => {
    // What was at 150, 100 in the canvas is still there, twice as large.
    assert.deepStrictEqual(carry(frame, frame.first, [150, 100], [150, 100], 2), { x: 450, y: 300, zoom: 1 })
    assert.deepStrictEqual(carry(frame, frame.first, [150, 100], [170, 100], 2), { x: 430, y: 300, zoom: 1 })
  })

  it("comes back to where it was at first on the way out", () => {
    const part: Frame = { ...frame, photo: { width: 4000, height: 3000 }, first: { x: 600, y: 400, zoom: 1 } }
    const far = { x: 3000, y: 2000, zoom: 2 }
    assert.approximately(carry(part, far, [300, 200], [300, 200], 0.55).x, 600 + 2400 * 0.2, 0.001)
    assert.deepStrictEqual(carry(part, far, [300, 200], [300, 200], 0.5), part.first)
  })
})

describe("beside", () => {
  const stage = { width: 1440, height: 846 }

  it("puts the words in the empty space on the nearer side, level with the part", () => {
    const photo = { x: 408, y: 0, width: 624, height: 846 }
    const words = { width: roomBeside(photo) ?? 0, height: 240 }
    assert.strictEqual(words.width, 376)
    assert.deepStrictEqual(beside({ x: 592, y: 440, width: 270, height: 110 }, photo, words, stage), [1048, 375])
    assert.deepStrictEqual(beside({ x: 420, y: 0, width: 100, height: 50 }, photo, words, stage), [16, 46])
  })

  it("puts them below the part, or else beside it, when the photo leaves no space", () => {
    const photo = { x: 86, y: 0, width: 1269, height: 846 }
    const words = { width: 520, height: 171 }
    assert.isNull(roomBeside(photo))
    assert.deepStrictEqual(beside({ x: 600, y: 300, width: 200, height: 100 }, photo, words, stage), [440, 416])
    assert.deepStrictEqual(beside({ x: 1047, y: 597, width: 293, height: 249 }, photo, words, stage), [511, 636])
  })
})

import { assert, describe, it } from "@effect/vitest"
import { clipOf } from "../../src/ui/Cable.ts"

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const row = box(100, 50, 900, 650)
const all = "M0 0H800V600H0Z"

describe("what is left of a cable", () => {
  it("is what lies in its row and under no box", () => {
    assert.strictEqual(clipOf(row, [], box(500, 300, 500, 300)), `path(evenodd, "${all}")`)
    assert.strictEqual(
      clipOf(row, [box(300, 100, 400, 200)], box(500, 300, 500, 300)),
      `path(evenodd, "${all}M200 50H300V150H200Z")`
    )
  })

  it("goes over the box that it leads to, and over the one which that is in", () => {
    const boxes = [box(500, 280, 600, 400), box(450, 200, 700, 500)]
    assert.strictEqual(clipOf(row, boxes, box(500, 300, 500, 300)), `path(evenodd, "${all}")`)
  })

  it("cuts out a box in a box once", () => {
    const boxes = [box(300, 100, 400, 200), box(320, 120, 380, 180)]
    assert.strictEqual(clipOf(row, boxes, box(800, 300, 800, 300)), `path(evenodd, "${all}M200 50H300V150H200Z")`)
  })
})

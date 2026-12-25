import { assert, describe, it } from "@effect/vitest"
import { Array, Schema } from "effect"
import { compose } from "../../src/painter/Composition.ts"
import { type Layout, pack } from "../../src/painter/Layout.ts"
import { understand } from "../../src/painter/Words.ts"

const square = { width: 1024, height: 1024 }
const pages = [square, { width: 512, height: 1024 }, { width: 832, height: 1216 }, { width: 1536, height: 768 }]

const composed = (prompt: string, seed: number, page = square) => compose(understand(prompt), seed, page)

// A picture's numbers, and those of the picture in its bottle.
const numbersOf = (layout: Layout): ReadonlyArray<number> => [
  ...pack(layout),
  ...Array.flatMap(layout.figures, ({ inks, manner, stand }) => [...stand, ...manner, ...Array.flatten(inks)]),
  ...(layout.within ? numbersOf(layout.within.layout) : [])
]

describe("compose", () => {
  it("makes the same of the same request, and something else of another seed", () => {
    const first = numbersOf(composed("a cabin by a lake", 7))
    assert.deepStrictEqual(numbersOf(composed("a cabin by a lake", 7)), first)
    assert.notDeepEqual(numbersOf(composed("a cabin by a lake", 8)), first)
  })

  it("moves the details, but not the picture, for an edit that asks for nothing new", () => {
    const before = composed("a cabin by a lake", 7)
    const after = composed("a cozy cabin by a lake", 7)
    assert.notDeepEqual(after.salt, before.salt)
    assert.deepStrictEqual(after.camera, before.camera)
    assert.deepStrictEqual(after.figures, before.figures)
    assert.deepStrictEqual(after.skyTop, before.skyTop)
  })

  it("keeps the subject on the page, whatever its shape", () => {
    for (const subject of ["lighthouse", "sailboat", "cabin", "hot air balloon", "glass bottle"]) {
      for (const page of pages) {
        for (const seed of Array.range(1, 60)) {
          const { camera, figures, frame } = composed(subject, seed, page)
          const [, focal, horizon] = camera
          const [x, up, away, tall] = figures[figures.length - 1]?.stand ?? [Number.NaN, 0, 1, 0]
          const [half, top] = frame
          const where = `${subject}, seed ${seed}, ${page.width}x${page.height}`
          const foot = horizon + (focal * (up - camera[0])) / away
          assert.isBelow(Math.abs((focal * x) / away), half * 0.5, where)
          assert.isAtLeast(foot, 0, where)
          assert.isAtMost(foot + (focal * tall) / away, top * 0.99, where)
        }
      }
    }
  })

  it.prop(
    "has a number for everything, however little the picture follows the prompt",
    {
      words: Schema.Array(
        Schema.Literals([
          "bottle",
          "storm",
          "aurora",
          "planet",
          "desert",
          "island",
          "rain",
          "no",
          "in",
          "pink",
          "ships"
        ])
      ),
      seed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
      faith: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
    },
    ({ faith, seed, words }) =>
      Array.every(numbersOf(compose(understand(Array.join(words, " ")), seed, square, faith)), (x) =>
        Number.isFinite(x)
      )
  )
})

import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import type { Recipe } from "../../src/data/Collection.ts"
import { gpuOf } from "../../src/data/Gpus.ts"
import { answerOf, fieldOf, frontOf } from "../../src/workflows/field.ts"

const gpu = gpuOf("rtx-4090")

const recipe = (id: string, seconds: number, opened: number): Recipe => ({
  id,
  title: id,
  summary: "",
  task: "image",
  date: "2026-01-31",
  opened,
  bytes: 5e9,
  nodes: 9,
  parts: [],
  settings: {},
  cost: { load: 1, once: 0, step: seconds, steps: 1, memory: 8 },
  picture: { width: 1, height: 1 },
  place: { x: 0, y: 0 },
  kin: []
})

const recipes = [
  recipe("popular", 10, 900),
  recipe("quick", 2, 20),
  recipe("slow and rare", 30, 3),
  recipe("never used", 1, 0),
  recipe("quicker", 5, 200)
]
const field = fieldOf({ recipes, own: [], make: "image", gpu, by: "time" })
const front = frontOf(field.spots)
const within = (seconds: number) => Option.map(answerOf(front, seconds), ({ recipe: { id } }) => id)

describe("which workflow the page recommends", () => {
  it("is one that nothing is both quicker and used more than", () => {
    assert.deepStrictEqual(
      Array.map(front, ({ recipe: { id } }) => id),
      ["never used", "quick", "quicker", "popular"]
    )
  })

  it("is the one that is used most of those that are done in time", () => {
    assert.deepStrictEqual(within(60), Option.some("popular"))
    assert.deepStrictEqual(within(6), Option.some("quicker"))
    assert.deepStrictEqual(within(0.5), Option.none())
  })
})

describe("how high a workflow is on the canvas", () => {
  it("has a mark for each ten times as many uses, as far as the most used one", () => {
    assert.deepStrictEqual(
      Array.map(field.uses, ({ label }) => label),
      ["10", "100"]
    )
    assert.isTrue(Array.every(field.uses, ({ at }) => at > 0 && at < 1))
  })

  it("has no such marks where height says something else", () => {
    assert.deepStrictEqual(fieldOf({ recipes, own: [], make: "image", gpu, by: "likeness" }).uses, [])
    assert.deepStrictEqual(fieldOf({ recipes, own: [], make: "anything", gpu, by: "time" }).uses, [])
  })
})

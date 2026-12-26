import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import type { Cost, Recipe } from "../../src/data/Collection.ts"
import { gpuOf } from "../../src/data/Gpus.ts"
import { smallerThan } from "../../src/recipe/Broken.ts"

const cost: Cost = { load: 1, once: 1, step: 1, steps: 6, memory: 18 }
const ranWith = (times: number | null): Cost => ({
  ...cost,
  measured: { computer: 40, smaller: [{ memory: 12, times }], cards: {} }
})
const recipe: Recipe = {
  id: "motion",
  title: "Motion",
  summary: "",
  task: "restage",
  family: "Wan Animate",
  date: "2026-01-31",
  opened: 1,
  bytes: 22e9,
  nodes: 9,
  parts: [],
  settings: {},
  cost: ranWith(null),
  picture: { width: 1, height: 1 },
  place: { x: 0, y: 0 },
  kin: []
}
const near = (id: string, changes: Partial<Recipe>) => ({
  id,
  likeness: 0.9,
  adds: [],
  drops: [],
  differences: [],
  recipe: { ...recipe, id, ...changes }
})
const found = (...all: ReadonlyArray<ReturnType<typeof near>>) =>
  Option.map(smallerThan(recipe, all, gpuOf("rtx-4070")), ({ id }) => id)

describe("what the page names instead of a workflow that ran out of memory", () => {
  it("is not one with the same model, unless someone ran that with as little memory", () => {
    assert.deepStrictEqual(found(near("sibling", { cost })), Option.none())
    assert.deepStrictEqual(found(near("sibling", { cost: ranWith(2) })), Option.some("sibling"))
  })

  it("is the closest one for the same task that has enough", () => {
    assert.deepStrictEqual(
      found(
        near("too large", { family: "SCAIL-2", cost: ranWith(null) }),
        near("another task", { family: "SCAIL-2", task: "video", cost }),
        near("other model", { family: "SCAIL-2", cost })
      ),
      Option.some("other model")
    )
  })
})

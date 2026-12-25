import { assert, describe, it } from "@effect/vitest"
import type { Difference, Recipe } from "../../src/data/Collection.ts"
import { differenceOf } from "../../src/recipe/Relatives.ts"

const recipe: Recipe = {
  id: "moss",
  title: "MOSS-Image",
  summary: "",
  task: "image",
  date: "2026-01-31",
  opened: 1,
  bytes: 22e9,
  nodes: 9,
  parts: [],
  settings: {},
  cost: { load: 1, once: 1, step: 1, steps: 25, memory: 12, preferred: 0.5 },
  picture: { width: 1, height: 1 },
  place: { x: 0, y: 0 },
  kin: []
}
const other = (changes: Partial<Recipe>, differences: ReadonlyArray<Difference> = []) =>
  differenceOf({ adds: [], drops: [], differences, recipe: { ...recipe, ...changes } }, recipe)

describe("what is different about a workflow with the same parts", () => {
  it("is the size of its files, or what it is for", () => {
    assert.strictEqual(
      other({ bytes: 15e9 }),
      "The same parts and settings, with 15 GB of model files instead of 22 GB."
    )
    assert.strictEqual(other({ task: "video" }), "Makes a video from words.")
    assert.strictEqual(other({}), "The same parts and settings.")
  })

  it("is not said where nobody knows", () => {
    assert.isUndefined(other({ bytes: 0 }))
    assert.isUndefined(other({}, [{ setting: "width", from: 1024 }]))
    assert.strictEqual(
      other({ bytes: 15e9 }, [{ setting: "width", from: 1024 }]),
      "With 15 GB of model files instead of 22 GB."
    )
  })

  it("is a setting that both have", () => {
    assert.strictEqual(other({ bytes: 15e9 }, [{ setting: "steps", from: 25, to: 8 }]), "8 steps.")
  })
})

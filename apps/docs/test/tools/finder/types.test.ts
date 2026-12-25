import { assert, describe, it } from "@effect/vitest"
import { mostly, type Types } from "../../../src/tools/finder/types.ts"

const types: Types = {
  usual: ["IMAGE", "MASK", "LATENT"],
  rare: [],
  turns: [
    { from: "IMAGE", to: "LATENT", count: 9 },
    { from: "LATENT", to: "IMAGE", count: 7 },
    { from: "IMAGE", to: "IMAGE", count: 5 },
    { from: "IMAGE", to: "MASK", count: 2 }
  ]
}

describe("what nodes make most of a type", () => {
  it("is the two that the templates have most often", () => {
    assert.deepStrictEqual(mostly(types, "have", "IMAGE"), ["LATENT", "IMAGE"])
    assert.deepStrictEqual(mostly(types, "want", "IMAGE"), ["LATENT", "IMAGE"])
    assert.deepStrictEqual(mostly(types, "want", "MASK"), ["IMAGE"])
  })

  it("is nothing where no template has any", () => {
    assert.deepStrictEqual(mostly(types, "have", "MASK"), [])
  })
})

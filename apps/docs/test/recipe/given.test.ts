import { assert, describe, it } from "@effect/vitest"
import { none } from "../../src/engine/changes.ts"
import { givenTo, type Taken } from "../../src/recipe/given.ts"

const recipe: Taken = {
  id: "flux-schnell",
  file: undefined,
  changes: none,
  arrangement: "tidy",
  template: "flux_schnell",
  isOnDisk: false
}
const mine: Taken = { ...recipe, id: "own", file: "my cat.json", template: undefined, isOnDisk: true }
const changes = { "31": { steps: 8 }, "6": { text: "it's a cat" } }
const [run, mcp] = [{ canSet: true }, { canSet: false }]

describe("what a command is given", () => {
  it("is the gallery’s name of a recipe, with the changes where it can set them", () => {
    assert.deepStrictEqual(givenTo(mcp, recipe), { source: "gallery:flux_schnell", isWritten: false, set: [] })
    assert.deepStrictEqual(givenTo(run, { ...recipe, changes }), {
      source: "gallery:flux_schnell",
      isWritten: false,
      set: ["--set '6.text=it'\\''s a cat'", "--set 31.steps=8"]
    })
  })

  it("is the file with the changes for a command that can’t set them", () => {
    assert.deepStrictEqual(givenTo(mcp, { ...recipe, changes }), {
      source: "flux-schnell.json",
      isWritten: true,
      set: []
    })
    assert.deepStrictEqual(givenTo(mcp, { ...mine, changes }), {
      source: "my cat changed.json",
      isWritten: true,
      set: []
    })
  })

  it("is someone’s own file if they have one, and otherwise the one that the page writes", () => {
    assert.deepStrictEqual(givenTo(mcp, mine), { source: "my cat.json", isWritten: false, set: [] })
    assert.strictEqual(givenTo(run, { ...mine, isOnDisk: false }).isWritten, true)
    assert.strictEqual(givenTo(run, { ...recipe, template: undefined }).isWritten, true)
  })
})

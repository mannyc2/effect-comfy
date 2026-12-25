import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { broughtBy } from "../../../scripts/nodes/types.ts"
import { withoutTexts } from "../../../scripts/specs.ts"

const inputs = (required: Readonly<Record<string, unknown>>) => ({ required, optional: {}, hidden: {} })
const node = (name: string, required: Readonly<Record<string, unknown>>, output: ReadonlyArray<string>) => ({
  name,
  input: inputs(required),
  output,
  output_name: output,
  display_name: "A node",
  category: "test"
})
const recorded = {
  LoadImage: {
    ...node("LoadImage", { description: ["STRING", { tooltip: "Words." }] }, ["IMAGE", "MASK"]),
    description: "Loads."
  },
  Resize: node("Resize", { input: ["IMAGE,MASK", {}] }, ["*"]),
  Switch: node("Switch", { on: ["BOOLEAN", {}], one: ["*", {}] }, ["*"])
}

describe("broughtBy", () => {
  it.effect("has the type of what came to a node that gives it back", () =>
    Effect.gen(function* () {
      const specs = NodeSpec.fromObjectInfo(yield* Schema.decodeEffect(NodeSpec.ObjectInfo)(recorded))
      const workflow = {
        "1": { class_type: "LoadImage", inputs: {} },
        "2": { class_type: "Resize", inputs: { input: ["1", 0] } },
        "3": { class_type: "Switch", inputs: { on: true, one: ["2", 0] } },
        "4": { class_type: "Resize", inputs: { input: ["1", 1] } },
        // Nothing but itself comes to it.
        "5": { class_type: "Switch", inputs: { on: true, one: ["5", 0] } }
      }
      assert.deepStrictEqual(broughtBy(specs, workflow, { id: "2", slot: 0 }), Option.some("IMAGE"))
      assert.deepStrictEqual(broughtBy(specs, workflow, { id: "3", slot: 0 }), Option.some("IMAGE"))
      assert.deepStrictEqual(broughtBy(specs, workflow, { id: "4", slot: 0 }), Option.some("MASK"))
      assert.deepStrictEqual(broughtBy(specs, workflow, { id: "5", slot: 0 }), Option.none())
    })
  )
})

describe("withoutTexts", () => {
  it("leaves out what ComfyUI says, and not an input that is called so", () => {
    const { description, input } = recorded.LoadImage
    assert.strictEqual(description, "Loads.")
    assert.deepStrictEqual(withoutTexts({ description, input }), { input: inputs({ description: ["STRING", {}] }) })
  })
})

import { assert, describe, it } from "@effect/vitest"
import { costWith } from "../../src/estimate/cost.ts"
import { takesWith } from "../../src/estimate/takes.ts"

const sampler = (steps: number) => ({ class_type: "KSampler", inputs: { steps } })
const workflowOf = (first: number, second: number) => ({
  "1": sampler(first),
  "2": sampler(second),
  "3": { class_type: "VAEDecode", inputs: {} }
})
const takes = [
  { node: "1", seconds: 10, steps: 10 },
  { node: "2", seconds: 5, steps: 5 },
  { node: "3", seconds: 2 }
]
const cost = { load: 1, once: 2, step: 1, steps: 15, memory: 8 }

describe("a measured workflow that someone sets to something else", () => {
  it("takes longer only in the nodes that have more to do", () => {
    assert.deepStrictEqual(
      takesWith(
        takes,
        { workflow: workflowOf(10, 5), cost },
        { workflow: workflowOf(20, 5), cost: { ...cost, once: 4 } }
      ),
      [
        { node: "1", seconds: 20, steps: 20 },
        { node: "2", seconds: 5, steps: 5 },
        { node: "3", seconds: 4 }
      ]
    )
  })

  it("keeps the steps of all its samplers when the settings stay the same", () => {
    // The settings are of the sampler with the most steps, which makes 10 of the 15.
    assert.strictEqual(costWith(cost, "image", { steps: 10 }, { steps: 10 }).steps, 15)
    assert.strictEqual(costWith(cost, "image", { steps: 10 }, { steps: 20 }).steps, 30)
  })
})

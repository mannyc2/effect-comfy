import { assert, describe, it } from "@effect/vitest"
import type { Cost } from "../../src/data/Collection.ts"
import { pricedWith } from "../../src/estimate/takes.ts"

const sampler = (steps: number, cfg: number) => ({ class_type: "KSampler", inputs: { steps, cfg } })
const workflowOf = (first: number, second: number) => ({
  // A `cfg` of 1 makes a step do half the work, which the time of its steps has in it already.
  "1": sampler(first, 7),
  "2": sampler(second, 1),
  "3": { class_type: "VAEDecode", inputs: {} }
})
/** The first sampler has quick steps, and the second slow ones. Each takes a second before its first step. */
const from = {
  workflow: workflowOf(10, 5),
  takes: [
    { node: "1", seconds: 2, steps: 10, step: 0.1 },
    { node: "2", seconds: 11, steps: 5, step: 2 },
    { node: "3", seconds: 3 }
  ],
  cost: { load: 1, once: 5, step: 11 / 15, steps: 15, memory: 8 }
}
const secondsOf = ({ once, step, steps }: Cost) => Math.round((once + step * steps) * 1000) / 1000
const setTo = (first: number, second: number) => pricedWith(from, workflowOf(first, second), "image")

describe("a measured workflow that someone sets to something else", () => {
  it("takes as much longer as the sampler that has more to do", () => {
    assert.strictEqual(secondsOf(from.cost), 16)
    assert.strictEqual(secondsOf(setTo(20, 5).cost), 17)
    // Also when it isn't the one with the most steps, or becomes that.
    assert.strictEqual(secondsOf(setTo(10, 6).cost), 18)
    assert.strictEqual(secondsOf(setTo(10, 15).cost), 36)
  })

  it("has that in the node, with the time before its first step as it was", () => {
    assert.deepStrictEqual(setTo(20, 5).takes, [
      { node: "1", seconds: 3, steps: 20, step: 0.1 },
      { node: "2", seconds: 11, steps: 5, step: 2 },
      { node: "3", seconds: 3 }
    ])
  })
})

import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { unread } from "../../src/describe/findings.ts"

const text = (words: string) => ({ class_type: "CLIPTextEncode", inputs: { text: words, clip: ["1", 0] } })
const sampler = (cfg: number, positive: string, negative: string) => ({
  class_type: "KSampler",
  inputs: { cfg, steps: 8, positive: [positive, 0], negative: [negative, 0] }
})
const about = (workflow: ApiWorkflow.ApiWorkflow) => Array.map(unread({ workflow }), ({ at }) => at?.node)

describe("a prompt that nothing reads", () => {
  it("is the negative one at a cfg of 1", () => {
    const prompts = { "2": text("a harbor"), "3": text("blurry") }
    assert.deepStrictEqual(about({ ...prompts, "4": sampler(1, "2", "3") }), ["3"])
    assert.deepStrictEqual(about({ ...prompts, "4": sampler(4, "2", "3") }), [])
  })

  it("is not the positive one, which some empty to have a negative one", () => {
    const zero = { class_type: "ConditioningZeroOut", inputs: { conditioning: ["2", 0] } }
    assert.deepStrictEqual(about({ "2": text("a harbor"), "3": zero, "4": sampler(1, "2", "3") }), [])
  })

  it("is not one that another sampler reads", () => {
    const nodes = { "2": text("a harbor"), "3": text("blurry"), "4": sampler(1, "2", "3") }
    assert.deepStrictEqual(about({ ...nodes, "5": sampler(3.5, "2", "3") }), [])
  })
})

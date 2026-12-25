import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { unread } from "../../src/describe/findings.ts"

const text = (words: string) => ({ class_type: "CLIPTextEncode", inputs: { text: words, clip: ["1", 0] } })
const sampler = (cfg: number, positive: string, negative: string) => ({
  class_type: "KSampler",
  inputs: { cfg, steps: 8, positive: [positive, 0], negative: [negative, 0] }
})
const about = (nodes: Readonly<Record<string, unknown>>) =>
  Effect.map(Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(nodes), (workflow) =>
    Array.map(unread({ workflow }), ({ at }) => at?.node)
  )

describe("a prompt that nothing reads", () => {
  it.effect("is the negative one at a cfg of 1", () =>
    Effect.gen(function* () {
      const prompts = { "2": text("a harbor"), "3": text("blurry") }
      assert.deepStrictEqual(yield* about({ ...prompts, "4": sampler(1, "2", "3") }), ["3"])
      assert.deepStrictEqual(yield* about({ ...prompts, "4": sampler(4, "2", "3") }), [])
    })
  )

  it.effect("is not the positive one, which some empty to have a negative one", () =>
    Effect.gen(function* () {
      const zero = { class_type: "ConditioningZeroOut", inputs: { conditioning: ["2", 0] } }
      assert.deepStrictEqual(yield* about({ "2": text("a harbor"), "3": zero, "4": sampler(1, "2", "3") }), [])
    })
  )

  it.effect("is not one that another sampler reads", () =>
    Effect.gen(function* () {
      const nodes = { "2": text("a harbor"), "3": text("blurry"), "4": sampler(1, "2", "3") }
      assert.deepStrictEqual(yield* about({ ...nodes, "5": sampler(3.5, "2", "3") }), [])
    })
  )
})

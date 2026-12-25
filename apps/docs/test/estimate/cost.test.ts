import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { gpuOf } from "../../src/data/Gpus.ts"
import { costOf } from "../../src/estimate/cost.ts"
import { fitOf } from "../../src/estimate/fit.ts"
import { settingsOf } from "../../src/estimate/settings.ts"
import { picture, turbo, wan } from "./workflows.ts"

const whole = costOf(turbo.whole)

describe("what a workflow takes", () => {
  it("needs the most for one of three parts, not for all files at once", () => {
    // The text encoder is 7.5 GB in memory and the model 11.5.
    assert.closeTo(whole.words, 8.3, 0.1)
    assert.closeTo(whole.model, 11.5, 0.1)
    assert.strictEqual(whole.memory, Math.max(whole.words, whole.model + whole.room))
    assert.closeTo(whole.files, 20.69, 0.01)
  })

  it("takes as long for a step whatever the weights are kept in", () => {
    const int8 = costOf(turbo.int8)
    assert.strictEqual(int8.step, whole.step)
    assert.strictEqual(int8.once, whole.once)
    assert.closeTo(int8.model, whole.model / 2, 0.1)
  })

  it("takes longer for each step of a larger picture, and more than its share", () => {
    const larger = costOf({ ...turbo.whole, workflow: picture("z_image_turbo_bf16.safetensors", { size: 2048 }) })
    assert.isAbove(larger.step, whole.step * 4)
    assert.isBelow(larger.step, whole.step * 7)
    assert.closeTo(larger.room, 3.6, 0.1)
  })

  it("looks twice where the prompt is weighed against none", () => {
    const weighed = costOf({ ...turbo.whole, workflow: picture("z_image_turbo_bf16.safetensors", { cfg: 4 }) })
    assert.strictEqual(weighed.looks, 2)
    assert.closeTo(weighed.step, whole.step * 2, 0.002)
    // Each look has the card for itself, so there is no more to find room for.
    assert.strictEqual(weighed.memory, whole.memory)
  })

  it("counts the halves of Wan 2.2 one after the other", () => {
    const cost = costOf(wan)
    assert.strictEqual(cost.steps, 4)
    assert.closeTo(cost.model, 9, 0.1)
    assert.closeTo(cost.room, 5.9, 0.1)
    assert.isUndefined(cost.isRough)
  })

  it("reads no file behind a switch that is off", () => {
    const { models, workflow } = turbo.whole
    const lora = { file: "slow.safetensors", folder: "loras", bytes: 1e9 }
    const switched = {
      ...workflow,
      "20": { class_type: "LoraLoaderModelOnly", inputs: { model: ["1", 0], lora_name: lora.file, strength_model: 1 } },
      "21": { class_type: "ComfySwitchNode", inputs: { switch: false, on_false: ["1", 0], on_true: ["20", 0] } },
      "6": { class_type: "KSampler", inputs: { ...workflow["6"]?.inputs, model: ["21", 0] } }
    }
    assert.deepStrictEqual(costOf({ ...turbo.whole, workflow: switched, models: [...models, lora] }), whole)
  })

  it("is rough if something had to be guessed", () => {
    const [main, ...others] = turbo.whole.models
    const unnamed = "fox_v2.safetensors"
    assert.isUndefined(whole.isRough)
    assert.isTrue(
      costOf({
        ...turbo.whole,
        family: undefined,
        workflow: picture(unnamed),
        models: [...Array.fromNullishOr(main).map((file) => ({ ...file, file: unnamed })), ...others]
      }).isRough
    )
  })

  it("goes by one like it if nothing says how large the files are", () => {
    const models = Array.map(turbo.whole.models, ({ file, folder }) => ({ file, folder }))
    assert.deepStrictEqual(costOf({ ...turbo.whole, models, like: whole }), { ...whole, isRough: true })
  })
})

describe("the size and the steps of a workflow", () => {
  it("are found behind a sum", () => {
    const { workflow } = wan
    const reckoned = {
      ...workflow,
      "20": { class_type: "PrimitiveInt", inputs: { value: 5 } },
      "21": { class_type: "ComfyMathExpression", inputs: { expression: "a * 16 + 1", "values.a": ["20", 0] } },
      "3": { class_type: "WanImageToVideo", inputs: { ...workflow["3"]?.inputs, length: ["21", 1] } }
    }
    assert.strictEqual(settingsOf(reckoned).frames, 81)
    assert.deepStrictEqual(costOf({ ...wan, workflow: reckoned }), costOf(wan))
  })
})

// Measured by InsiderLLM with ComfyUI 0.47: https://insiderllm.com/guides/local-ai-video-rtx-3060-vs-3090/
describe("next to what was measured", () => {
  const cost = costOf(wan)

  it("has Wan 2.2 14B on an RTX 3060 within its range, and about as much of it outside", () => {
    const { high, how, low, outside } = fitOf(cost, gpuOf("rtx-3060"))
    const measured = 5.1 * 60
    assert.isTrue(low < measured && measured < high, `${low} to ${high}`)
    assert.closeTo(outside, 4.1, 1)
    assert.strictEqual(how, "fits")
  })

  it("has it on an RTX 3090 too, where all of it has room", () => {
    const { high, low, outside } = fitOf(cost, gpuOf("rtx-3090"))
    const measured = 1.9 * 60
    assert.isTrue(low < measured && measured < high, `${low} to ${high}`)
    assert.strictEqual(outside, 0)
  })
})

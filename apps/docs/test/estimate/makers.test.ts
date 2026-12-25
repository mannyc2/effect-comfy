import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { bytesEach, makerOf } from "../../src/estimate/makers.ts"

describe("whose model a file is", () => {
  // Names that have another's name in them.
  it.each([
    ["z_image_turbo_bf16.safetensors", 2.8],
    ["qwen_image_edit_2511_fp8mixed.safetensors", 1.8],
    ["mage_flow_turbo_int8_convrot.safetensors", 6.5],
    ["pid_flux1_1024_to_4096_4step_bf16.safetensors", 0.04],
    ["ltx-video-2b-v0.9.5.safetensors", 5.5],
    ["ltxv-2b-0.9.8.safetensors", 5.5],
    ["ltx-2.3-22b-dev-fp8.safetensors", 9.856],
    ["flux-2-klein-9b-fp8.safetensors", 19.5],
    ["wan2.2_ti2v_5B_fp16.safetensors", 1.38],
    ["wan2.1_vace_14B_fp16.safetensors", 2.76],
    ["juggernautXL_v9.safetensors", 0.8]
  ])("%s", (file, room) => {
    assert.closeTo(Option.getOrThrow(makerOf(file, undefined)).room, room, 1e-6)
  })

  it("is what its family says if its name doesn't, and nobody's if neither does", () => {
    assert.strictEqual(Option.getOrThrow(makerOf("model.safetensors", "Krea 2")).room, 2.2)
    assert.isTrue(Option.isNone(makerOf("acestep_v1.5_xl_turbo_bf16.safetensors", "ACE-Step")))
  })
})

describe("what a weight takes", () => {
  it.each([
    ["wan2.2_i2v_high_noise_14B_Q4_K_M.gguf", 0.56],
    ["flux1-dev-Q8_0.gguf", 1.06],
    ["qwen_image_fp8_e4m3fn.safetensors", 1],
    ["krea2_turbo_int8_convrot.safetensors", 1],
    ["qwen3.5_9b_w4a8_gptq.safetensors", 0.56],
    ["z_image_turbo_bf16.safetensors", 2],
    ["flux1-dev.safetensors", 2]
  ])("%s", (file, bytes) => {
    assert.strictEqual(bytesEach(file), bytes)
  })
})

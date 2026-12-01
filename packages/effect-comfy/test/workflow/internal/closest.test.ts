import { assert, describe, it } from "@effect/vitest"
import { closest } from "../../../src/workflow/internal/closest.ts"

const near = (given: string, candidates: ReadonlyArray<string>) => closest(given, candidates, (each) => each)

describe("closest", () => {
  it("ignores case", () => {
    assert.deepStrictEqual(near("ksampler.STEPS", ["KSampler.seed", "KSampler.steps"]), ["KSampler.steps"])
  })

  it("finds a name after its node, and a file in a folder", () => {
    assert.deepStrictEqual(near("steps", ["3.seed", "3.steps", "KSampler.steps"]), ["3.steps", "KSampler.steps"])
    assert.deepStrictEqual(
      near("model.safetensors", ["other.safetensors", "SDXL/model.safetensors", "SD15\\model.safetensors"]),
      ["SDXL/model.safetensors", "SD15\\model.safetensors"]
    )
  })

  it("suggests only the nearest", () => {
    assert.deepStrictEqual(near("Positive.txt", ["Negative.text", "Positive.text"]), ["Positive.text"])
    assert.deepStrictEqual(near("sdxl_base.safetensors", ["flux1-dev.safetensors", "sd_xl_base_1.0.safetensors"]), [
      "sd_xl_base_1.0.safetensors"
    ])
  })

  it("falls back to candidates that contain what was given, unless it is short", () => {
    assert.deepStrictEqual(near("juggernaut", ["flux1-dev.safetensors", "juggernautXL_v9.safetensors"]), [
      "juggernautXL_v9.safetensors"
    ])
    assert.deepStrictEqual(near("xl", ["juggernautXL_v9.safetensors"]), [])
  })

  it("suggests nothing when nothing is near", () => {
    assert.deepStrictEqual(near("ddim", ["euler", "euler_ancestral", "dpmpp_2m"]), [])
    assert.deepStrictEqual(near("anything", []), [])
  })

  it("suggests at most three, in the candidates' order, each once", () => {
    assert.deepStrictEqual(near("seed", ["1.seed", "2.seed", "1.seed", "3.seed", "4.seed"]), [
      "1.seed",
      "2.seed",
      "3.seed"
    ])
  })

  it("compares candidates by their text and returns the candidates", () => {
    assert.deepStrictEqual(
      closest("7", [5, 7, 70], (choice) => `${choice}`),
      [7]
    )
  })
})

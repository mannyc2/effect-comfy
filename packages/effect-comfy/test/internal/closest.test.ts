import { assert, describe, it } from "@effect/vitest"
import { Option, String } from "effect"
import { closest, nearestText } from "../../src/internal/closest.ts"

const near = (given: string, candidates: ReadonlyArray<string>) => closest(given, candidates, (each) => [each])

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
      closest("7", [5, 7, 70], (choice) => [`${choice}`]),
      [7]
    )
  })

  it("ranks a name after its node above a name one edit away", () => {
    assert.deepStrictEqual(near("seed", ["3.seed", "seen", "KSampler.seed"]), ["3.seed", "KSampler.seed"])
    assert.deepStrictEqual(near("seed", ["seen", "need"]), ["seen", "need"])
  })

  it("does not suggest a short name that shares nothing with what was given", () => {
    assert.deepStrictEqual(near("x", ["a", "b", "y"]), [])
    assert.deepStrictEqual(near("9", ["1", "4", "19", "12"]), [])
    assert.deepStrictEqual(near("12", ["4", "13", "9", "34"]), ["13"])
    assert.deepStrictEqual(near("steps", ["stepz", "seeds"]), ["stepz"])
  })

  // Every text ends with no text, so "" was taken as a name after its node
  // in any candidate ending in a separator.
  it("suggests nothing for no text", () => {
    assert.deepStrictEqual(near("", ["models/", "3.", "C:\\", "a"]), [])
  })

  it("suggests a candidate once, by the nearest of its texts", () => {
    const steps = { address: "3.steps", names: ["KSampler.steps"] }
    const seed = { address: "3.seed", names: ["KSampler.seed"] }
    assert.deepStrictEqual(
      closest("steps", [steps, seed], (parameter) => [...parameter.names, parameter.address]),
      [steps]
    )
  })

  it("finds the nearest of a candidate's texts, the first on a tie", () => {
    assert.deepStrictEqual(nearestText("steps", ["KSampler.steps", "3.steps"]), Option.some("KSampler.steps"))
    assert.deepStrictEqual(nearestText("3.step", ["KSampler.steps", "3.steps"]), Option.some("3.steps"))
    assert.deepStrictEqual(nearestText("cfg", ["KSampler.steps"]), Option.none())
  })

  it("counts edits", () => {
    // Up to three edits for nine characters: substitutions, deletions, insertions.
    assert.deepStrictEqual(near("abcdefghi", ["xbcdefgxx"]), ["xbcdefgxx"])
    assert.deepStrictEqual(near("abcdefghi", ["bcdefgh"]), ["bcdefgh"])
    assert.deepStrictEqual(near("abcdefghi", ["abcXdefghiYZ"]), ["abcXdefghiYZ"])
    assert.deepStrictEqual(near("abcdefghi", ["axcxexgxi", "abcde", ""]), [])
    // One edit for five characters: a swap of two side by side is one.
    assert.deepStrictEqual(near("widht", ["width", "height"]), ["width"])
    assert.deepStrictEqual(near("widht", ["whidt"]), [])
  })
})

describe("closest with long text", () => {
  it("compares text longer than a file name whole, not by its edits", () => {
    const long = String.repeat("x", 300)
    assert.deepStrictEqual(near(`${long}y`, [`${long}z`]), [])
    assert.deepStrictEqual(near(`${long}y`, [`${long}Y`, "x"]), [`${long}Y`])
    assert.deepStrictEqual(near(String.repeat("x", 255), [`${String.repeat("x", 254)}y`]), [
      `${String.repeat("x", 254)}y`
    ])
  })
})

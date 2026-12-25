import { describe, expect, it } from "@effect/vitest"
import { countsOf, endsAt, socketFor } from "../../../src/tools/nodes/counting.ts"

const picture = {
  "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "one.safetensors" } },
  "2": { class_type: "CLIPTextEncode", inputs: { text: "a cat", clip: ["1", 1] } },
  "3": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 1] } },
  "4": {
    class_type: "KSampler",
    inputs: { model: ["1", 0], positive: ["2", 0], negative: ["3", 0], steps: 20, cfg: 7 }
  },
  "5": { class_type: "VAEDecode", inputs: { samples: ["4", 0], vae: ["1", 2] } }
}
const quick = {
  "1": { class_type: "UNETLoader", inputs: { unet_name: "two.safetensors" } },
  "2": { class_type: "PrimitiveInt", inputs: { value: 4 } },
  "3": { class_type: "KSampler", inputs: { model: ["1", 0], steps: ["2", 0], cfg: 1 } },
  "4": { class_type: "KSampler", inputs: { model: ["1", 0], steps: 20, cfg: 1 } }
}
const grid = {
  "1": { class_type: "LoadImage", inputs: { image: "a.png" } },
  "2": { class_type: "BatchImages", inputs: { "images.image0": ["1", 0], "images.image1": ["1", 0] } }
}

describe("countsOf", () => {
  const { ties, uses } = countsOf([picture, quick])

  it("counts the nodes of a class, and the workflows that have one", () => {
    expect(uses["KSampler"]).toMatchObject({ nodes: 3, flows: 2 })
    expect(uses["CLIPTextEncode"]).toMatchObject({ nodes: 2, flows: 1 })
    expect(uses["SaveImage"]).toBeUndefined()
  })

  it("counts what an input is set to, and apart from it how often a wire sets it", () => {
    expect(uses["KSampler"]?.values["cfg"]).toEqual([
      { value: 1, count: 2 },
      { value: 7, count: 1 }
    ])
    expect(uses["KSampler"]?.values["steps"]).toEqual([{ value: 20, count: 2 }])
    expect(uses["KSampler"]?.wired).toMatchObject({ steps: 1, cfg: 0, model: 3 })
  })

  it("finds what is connected to an input, most often first", () => {
    expect(endsAt(ties, { side: "inputs", name: "KSampler", key: "model" })).toEqual([
      { name: "UNETLoader", at: "0", count: 2 },
      { name: "CheckpointLoaderSimple", at: "0", count: 1 }
    ])
  })

  it("finds where an output goes, each input of a class on its own", () => {
    expect(endsAt(ties, { side: "outputs", name: "CheckpointLoaderSimple", output: 1 })).toEqual([
      { name: "CLIPTextEncode", at: "clip", count: 2 }
    ])
    expect(endsAt(ties, { side: "outputs", name: "CLIPTextEncode", output: 0 })).toEqual([
      { name: "KSampler", at: "positive", count: 1 },
      { name: "KSampler", at: "negative", count: 1 }
    ])
    expect(endsAt(ties, { side: "outputs", name: "VAEDecode", output: 0 })).toEqual([])
  })

  it("counts all inputs of a list at the one that is drawn for them", () => {
    const { ties: counted } = countsOf([grid], (name) => (name === "BatchImages" ? ["images.image0"] : []))
    expect(counted).toEqual([{ from: "LoadImage", output: 0, to: "BatchImages", key: "images.image0", count: 2 }])
  })
})

describe("socketFor", () => {
  it("leaves an input that has a socket, or that has no list, as it is", () => {
    expect(socketFor(["images.image0", "images.image1"], "images.image1")).toBe("images.image1")
    expect(socketFor(["images.image0"], "images")).toBe("images")
    expect(socketFor([], "resize_type.width")).toBe("resize_type.width")
  })
})

/**
 * ComfyUI's node classes as `Graph` nodes, written by `comfy codegen`.
 * Run it again rather than editing this file.
 */

import { Graph } from "../../src/graph/index.ts"

export const CLIPTextEncode = Graph.node("CLIPTextEncode", {
  title: "CLIP Text Encode (Prompt)",
  inputs: {
    text: Graph.string(),
    /** Fixture text: the text encoder. */
    clip: Graph.link("CLIP")
  },
  outputs: [["CONDITIONING", "CONDITIONING"]]
})

/** Fixture text: reads a checkpoint file. */
export const CheckpointLoaderSimple = Graph.node("CheckpointLoaderSimple", {
  title: "Load Checkpoint",
  inputs: {
    /** Fixture text: which checkpoint file. */
    ckpt_name: Graph.file()
  },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"],
    ["VAE", "VAE"]
  ]
})

export const EmptyLatentImage = Graph.node("EmptyLatentImage", {
  title: "Empty Latent Image",
  inputs: {
    width: Graph.int({ default: 512, min: 16, max: 16384 }),
    height: Graph.int({ default: 512, min: 16, max: 16384 }),
    batch_size: Graph.int({ default: 1, min: 1, max: 4096 })
  },
  outputs: [["LATENT", "LATENT"]]
})

export const ExampleDynamic = Graph.node("ExampleDynamic", {
  inputs: {
    values: Graph.dynamic("COMFY_AUTOGROW_V3"),
    either: Graph.link("IMAGE", "MASK"),
    anything: Graph.link("*")
  },
  outputs: [["COMBO", "COMBO"]]
})

export const ImageScaleBy = Graph.node("ImageScaleBy", {
  title: "Upscale Image By",
  inputs: {
    image: Graph.link("IMAGE"),
    upscale_method: Graph.combo(["nearest-exact", "bilinear", "area"], { default: "bilinear" }),
    scale_by: Graph.float({ default: 1, min: 0.01, max: 8 }),
    /** Fixture text: an optional mask. */
    mask: Graph.optional(Graph.link("MASK")),
    sharpen: Graph.optional(Graph.boolean({ default: false }))
  },
  outputs: [["IMAGE", "IMAGE"]]
})

export const KSampler = Graph.node("KSampler", {
  inputs: {
    model: Graph.link("MODEL"),
    seed: Graph.int({ default: 0, min: 0, max: 18446744073709551616, control: true }),
    steps: Graph.int({ default: 20, min: 1, max: 10000 }),
    cfg: Graph.float({ default: 8, min: 0, max: 100 }),
    sampler_name: Graph.combo(["euler", "euler_ancestral", "dpmpp_2m"], { default: "euler" }),
    scheduler: Graph.combo(["normal", "karras"], { default: "normal" }),
    positive: Graph.link("CONDITIONING"),
    negative: Graph.link("CONDITIONING"),
    latent_image: Graph.link("LATENT"),
    denoise: Graph.float({ default: 1, min: 0, max: 1 })
  },
  outputs: [["LATENT", "LATENT"]]
})

export const LoadImage = Graph.node("LoadImage", {
  title: "Load Image",
  inputs: {
    image: Graph.file({ upload: "image" })
  },
  outputs: [
    ["IMAGE", "IMAGE"],
    ["MASK", "MASK"]
  ]
})

export const SaveImage = Graph.node("SaveImage", {
  title: "Save Image",
  inputs: {
    images: Graph.link("IMAGE"),
    filename_prefix: Graph.string({ default: "ComfyUI" })
  },
  outputs: []
})

export const VAEDecode = Graph.node("VAEDecode", {
  title: "VAE Decode",
  inputs: {
    samples: Graph.link("LATENT"),
    vae: Graph.link("VAE")
  },
  outputs: [["IMAGE", "IMAGE"]]
})

/**
 * What this file was generated from. `comfy codegen --check` compares the
 * hashes with the server's node classes.
 */
export const generatedFrom = {
  comfyui: "0.46.0",
  hashes: {
    CLIPTextEncode: "305b58d7",
    CheckpointLoaderSimple: "2ed33873",
    EmptyLatentImage: "e0d4bcea",
    ExampleDynamic: "f3530cc0",
    ImageScaleBy: "1dd42b45",
    KSampler: "018f7e15",
    LoadImage: "2f4940a4",
    SaveImage: "1ba87cbe",
    VAEDecode: "eaab1962"
  }
}

/**
 * ComfyUI's node classes as `Graph` nodes, written by `comfy codegen`.
 * Run it again rather than editing this file.
 */

import { Graph } from "../../../../src/graph/index.ts"

export const BatchImages = Graph.node("BatchImages", {
  title: "Batch Images",
  inputs: {
    images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 8 }, min: 1 })
  },
  outputs: [["IMAGE", "IMAGE"]]
})

export const Blend = Graph.node("Blend", {
  inputs: {
    image: Graph.link("IMAGE"),
    weights: Graph.autogrow(Graph.float({ default: 1 }), { names: ["shadows", "highlights"], min: 0 })
  },
  outputs: [["IMAGE", "IMAGE"]]
})

export const CheckpointLoaderSimple = Graph.node("CheckpointLoaderSimple", {
  title: "Load Checkpoint",
  inputs: {
    ckpt_name: Graph.file()
  },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"],
    ["VAE", "VAE"]
  ]
})

export const Curves = Graph.node("Curves", {
  inputs: {
    image: Graph.link("IMAGE"),
    preset: Graph.combo(["linear", "contrast"], { default: "linear" }),
    strength: Graph.float({ default: 1, min: 0, max: 2 })
  },
  outputs: [["IMAGE", "IMAGE"]]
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

export const LoraStack = Graph.node("LoraStack", {
  title: "LoRA Stack",
  inputs: {
    model: Graph.link("MODEL"),
    loras: Graph.dynamicGroup(
      {
        lora_name: Graph.file(),
        strength: Graph.float({ default: 1 })
      },
      { min: 1, max: 4 }
    )
  },
  outputs: [["MODEL", "MODEL"]]
})

export const SaveImageAdvanced = Graph.node("SaveImageAdvanced", {
  title: "Save Image (Advanced)",
  inputs: {
    images: Graph.link("IMAGE"),
    filename_prefix: Graph.string({ default: "ComfyUI" }),
    format: Graph.dynamicCombo({
      png: {
        bit_depth: Graph.combo(["8-bit", "16-bit"], { default: "8-bit" })
      },
      webp: {}
    })
  },
  outputs: []
})

/**
 * What this file was generated from. `comfy codegen --check` compares the
 * hashes with the server's node classes.
 */
export const generatedFrom = {
  hashes: {
    BatchImages: "10ec90b2",
    Blend: "dc663483",
    CheckpointLoaderSimple: "e3149d0e",
    Curves: "33491619",
    LoadImage: "2f4940a4",
    LoraStack: "17ff9578",
    SaveImageAdvanced: "cf3725e1"
  }
}

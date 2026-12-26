/** A class with each kind of input that expands into others, as ComfyUI 0.46.4 lists them, cut short. */
import { Graph } from "../../src/graph/index.ts"

/** Its `format` is a DynamicCombo, whose avif option holds another. */
export const SaveImageAdvanced = Graph.node("SaveImageAdvanced", {
  inputs: {
    images: Graph.link("IMAGE"),
    format: Graph.dynamicCombo({
      png: {
        bit_depth: Graph.combo(["8-bit", "16-bit"], { default: "8-bit" }),
        channels: Graph.optional(Graph.combo(["auto", "RGB (3 channels)"], { default: "auto" }))
      },
      exr: { bit_depth: Graph.combo(["32-bit float", "16-bit float"], { default: "16-bit float" }) },
      avif: {
        crf: Graph.int({ default: 18, min: 1, max: 63 }),
        save_mode: Graph.dynamicCombo({
          "still images": {},
          animated: { fps: Graph.float({ default: 6 }), loop_count: Graph.int({ default: 0 }) }
        })
      }
    })
  },
  outputs: [["images", "IMAGE"]]
})

/** Its `sign_mode` is a DynamicCombo that may be left out. */
export const Remesh = Graph.node("Remesh", {
  inputs: { sign_mode: Graph.optional(Graph.dynamicCombo({ solid: {}, hollow: { fill: Graph.int({ min: 0 }) } })) },
  outputs: []
})

/** Its `images` are an Autogrow: `images.image0` and on. */
export const BatchImages = Graph.node("BatchImagesNode", {
  inputs: { images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 3 }, min: 2 }) },
  outputs: [["IMAGE", "IMAGE"]]
})

/** Its `images` are an Autogrow whose template is optional, so that none of the copies is needed. */
export const References = Graph.node("ReferenceMultiLatent", {
  inputs: {
    images: Graph.autogrow(Graph.optional(Graph.link("IMAGE")), { names: { prefix: "image_", max: 4 }, min: 1 })
  },
  outputs: []
})

/** Its `loras` are a DynamicGroup: `loras.0.lora_name` and on. */
export const LoadLoras = Graph.node("LoadLoraModel", {
  inputs: {
    model: Graph.link("MODEL"),
    loras: Graph.dynamicGroup(
      { lora_name: Graph.file(), strength: Graph.float({ default: 1, min: -100, max: 100 }) },
      { min: 1, max: 20 }
    )
  },
  outputs: [["MODEL", "MODEL"]]
})

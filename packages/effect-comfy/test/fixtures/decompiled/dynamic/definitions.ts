/**
 * What the module in this folder was written from: `nodes.ts` is what
 * `NodeCodegen` writes for `classes`, formatted, and `workflow.ts` what
 * `GraphCodegen` writes for `nodes`.
 */
import type { ApiWorkflow } from "../../../../src/workflow/index.ts"

/**
 * Classes with each of ComfyUI's V3 dynamic inputs, as `/object_info` lists
 * them, cut short: an Autogrow that numbers its copies (`BatchImagesNode`'s
 * images) and one that names them, a DynamicCombo whose options add inputs or
 * none (`SaveImageAdvanced`'s format), and a DynamicGroup (`LoadLoraModel`'s
 * loras).
 */
export const classes = {
  CheckpointLoaderSimple: {
    name: "CheckpointLoaderSimple",
    display_name: "Load Checkpoint",
    input: { required: { ckpt_name: [["model.safetensors"], {}] } },
    output: ["MODEL", "CLIP", "VAE"],
    output_name: ["MODEL", "CLIP", "VAE"]
  },
  LoadImage: {
    name: "LoadImage",
    display_name: "Load Image",
    input: { required: { image: [["cat.png", "dog.png"], { image_upload: true }] } },
    output: ["IMAGE", "MASK"],
    output_name: ["IMAGE", "MASK"]
  },
  BatchImages: {
    name: "BatchImages",
    display_name: "Batch Images",
    input: {
      required: {
        images: [
          "COMFY_AUTOGROW_V3",
          { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 1, max: 8 } }
        ]
      }
    },
    output: ["IMAGE"]
  },
  Blend: {
    name: "Blend",
    input: {
      required: {
        image: ["IMAGE", {}],
        weights: [
          "COMFY_AUTOGROW_V3",
          {
            template: {
              input: { required: { weight: ["FLOAT", { default: 1 }] } },
              names: ["shadows", "highlights"],
              min: 0
            }
          }
        ]
      }
    },
    output: ["IMAGE"]
  },
  Curves: {
    name: "Curves",
    input: {
      required: {
        image: ["IMAGE", {}],
        preset: [["linear", "contrast"], { default: "linear" }],
        strength: ["FLOAT", { default: 1, min: 0, max: 2 }]
      }
    },
    output: ["IMAGE"]
  },
  LoraStack: {
    name: "LoraStack",
    display_name: "LoRA Stack",
    input: {
      required: {
        model: ["MODEL", {}],
        loras: [
          "COMFY_DYNAMICGROUP_V3",
          {
            template: { required: { lora_name: ["COMBO", { options: [] }], strength: ["FLOAT", { default: 1 }] } },
            min: 1,
            max: 4
          }
        ]
      }
    },
    output: ["MODEL"]
  },
  SaveImageAdvanced: {
    name: "SaveImageAdvanced",
    display_name: "Save Image (Advanced)",
    input: {
      required: {
        images: ["IMAGE", {}],
        filename_prefix: ["STRING", { default: "ComfyUI" }],
        format: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              {
                key: "png",
                inputs: { required: { bit_depth: ["COMBO", { default: "8-bit", options: ["8-bit", "16-bit"] }] } }
              },
              { key: "webp", inputs: { required: {} } }
            ]
          }
        ]
      }
    },
    output: [],
    output_node: true
  }
}

/** A workflow of these classes, out of order, and of one that they lack. */
export const nodes: Record<string, ApiWorkflow.ApiNode> = {
  "1": {
    class_type: "BatchImages",
    inputs: { "images.image0": ["11", 0], "images.image2": ["12", 0] },
    _meta: { title: "Batch Images" }
  },
  "2": {
    class_type: "Blend",
    inputs: { image: ["1", 0], "weights.highlights": 0.5 },
    _meta: { title: "Blend" }
  },
  "3": {
    class_type: "Curves",
    inputs: { image: ["2", 0], preset: "contrast", strength: 1.5 },
    _meta: { title: "Curves" }
  },
  "4": {
    class_type: "SaveImageAdvanced",
    inputs: { images: ["3", 0], filename_prefix: "curves", format: "png", "format.bit_depth": "16-bit" },
    _meta: { title: "Save PNG" }
  },
  "5": {
    class_type: "SaveImageAdvanced",
    inputs: { images: ["3", 0], filename_prefix: "curves", format: "webp" },
    _meta: { title: "Save WebP" }
  },
  "7": {
    class_type: "LoraStack",
    inputs: {
      model: ["10", 0],
      "loras.0.lora_name": "detail.safetensors",
      "loras.0.strength": 0.8,
      "loras.1.lora_name": "style.safetensors",
      "loras.1.strength": 0.4
    },
    _meta: { title: "LoRA Stack" }
  },
  "8": {
    class_type: "Upscale (Custom)",
    inputs: {
      image: ["3", 0],
      sizes: {
        __value__: [
          [512, 512],
          [1024, 1024]
        ]
      },
      note: 'A "sharper" look, with a\u{200B}hidden break'
    },
    _meta: { title: "Upscale (Custom)" }
  },
  "10": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "model.safetensors" },
    _meta: { title: "Load Checkpoint" }
  },
  "11": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Cat" } },
  "12": { class_type: "LoadImage", inputs: { image: "dog.png" }, _meta: { title: "Dog" } }
}

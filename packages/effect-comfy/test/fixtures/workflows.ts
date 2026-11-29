/**
 * Workflows in ComfyUI's API format, using the classes in `objectInfo.ts`.
 */
import type { ComfySchema } from "../../src/index.ts"

// ComfyUI's default text-to-image workflow, as Export (API) writes it.
export const txt2img: ComfySchema.Workflow = {
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 156680208700286,
      steps: 20,
      cfg: 8,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    },
    _meta: { title: "KSampler" }
  },
  "4": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "v1-5-pruned-emaonly.safetensors" },
    _meta: { title: "Load Checkpoint" }
  },
  "5": {
    class_type: "EmptyLatentImage",
    inputs: { width: 512, height: 512, batch_size: 1 },
    _meta: { title: "Empty Latent Image" }
  },
  "6": {
    class_type: "CLIPTextEncode",
    inputs: { text: "a cat in a hat", clip: ["4", 1] },
    _meta: { title: "Positive" }
  },
  "7": {
    class_type: "CLIPTextEncode",
    inputs: { text: "blurry", clip: ["4", 1] },
    _meta: { title: "Negative" }
  },
  "8": {
    class_type: "VAEDecode",
    inputs: { samples: ["3", 0], vae: ["4", 2] },
    _meta: { title: "VAE Decode" }
  },
  "9": {
    class_type: "SaveImage",
    inputs: { filename_prefix: "ComfyUI", images: ["8", 0] },
    _meta: { title: "Save Image", cnr_id: "comfy-core" }
  }
}

/** Loads an image and saves it scaled, for uploads and optional inputs. */
export const upscale: ComfySchema.Workflow = {
  "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
  "2": {
    class_type: "ImageScaleBy",
    inputs: { image: ["1", 0], upscale_method: "area", scale_by: 2 },
    _meta: { title: "Upscale" }
  },
  "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "big" }, _meta: { title: "Big" } },
  "4": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "small" }, _meta: { title: "Small" } }
}

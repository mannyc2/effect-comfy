import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** Paints a photo over. `image` is where ComfyUI has it. */
export const workflowOf = (image: string) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "sd_xl_base_1.0.safetensors"
  })
  const [photo] = Nodes.LoadImage({ image })
  // This model makes one megapixel. A phone's photo has twelve.
  const pixels = Nodes.ImageScaleToTotalPixels({
    image: photo,
    megapixels: 1,
    upscale_method: "lanczos"
  })
  const text = "a gouache painting on rough paper"
  const latent = Nodes.KSampler({
    model,
    denoise: 0.6,
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }),
    latent_image: Nodes.VAEEncode({ pixels, vae })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    picture: Nodes.SaveImage({ images, filename_prefix: "night" })
  }).workflow
}

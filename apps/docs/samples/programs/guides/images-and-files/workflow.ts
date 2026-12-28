import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** Paints a picture over: `image` is its name on the server. */
export const paint = (image: string, text: string) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "sd_xl_base_1.0.safetensors"
  })
  const [sketch] = Nodes.LoadImage({ image })
  // This model makes one megapixel. A phone's photo has twelve.
  const pixels = Nodes.ImageScaleToTotalPixels({
    image: sketch,
    megapixels: 1,
    upscale_method: "lanczos"
  })
  const latent = Nodes.KSampler({
    model,
    denoise: 0.75,
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }),
    latent_image: Nodes.VAEEncode({ pixels, vae })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    painting: Nodes.SaveImage({ images, filename_prefix: "cabin" }),
    preview: Nodes.PreviewImage({ images })
  })
}

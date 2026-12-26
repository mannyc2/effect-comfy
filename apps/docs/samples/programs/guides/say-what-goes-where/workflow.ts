import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** Makes a picture with FLUX 3 Klein. */
export const paint = (text: string | Graph.Output<"STRING">) => {
  const model = Nodes.UNETLoader({
    unet_name: "flux3-image-klein-int8-convrot.safetensors"
  })
  const clip = Nodes.CLIPLoader({
    clip_name: "qwen3vl_4b_int8_convrot.safetensors",
    type: "flux3"
  })
  const vae = Nodes.VAELoader({ vae_name: "flux2-vae.safetensors" })
  const latent = Nodes.KSampler({
    model,
    steps: 16,
    cfg: 1,
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "", clip }),
    latent_image: Nodes.EmptyFlux2LatentImage()
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    picture: Nodes.SaveImage({ images, filename_prefix: "boat" })
  })
}

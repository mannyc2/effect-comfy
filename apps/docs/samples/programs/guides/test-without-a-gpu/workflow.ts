import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

export interface Wanted {
  readonly text: string
  readonly width: number
  readonly height: number
}

/** A picture of what the text says, in the size that you want. */
export const picture = ({ height, text, width }: Wanted) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "sd_xl_base_1.0.safetensors"
  })
  const latent = Nodes.KSampler({
    model,
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }),
    latent_image: Nodes.EmptyLatentImage({ width, height })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    sampler: latent,
    picture: Nodes.SaveImage({ images, filename_prefix: "paint" })
  })
}

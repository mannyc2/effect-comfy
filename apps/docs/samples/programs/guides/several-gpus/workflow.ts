import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** The models, each with what it wants from the sampler. */
const models = {
  flux: {
    ckpt_name: "flux1-schnell-fp8.safetensors",
    steps: 4,
    cfg: 1
  },
  sdxl: {
    ckpt_name: "sd_xl_base_1.0.safetensors",
    steps: 20,
    cfg: 8
  }
} as const
export type Model = keyof typeof models

/** A picture of what the text says, in a file with that name. */
export const picture = (
  name: string,
  text: string,
  use: Model = "flux"
) => {
  const { cfg, ckpt_name, steps } = models[use]
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name
  })
  const latent = Nodes.KSampler({
    model,
    steps,
    cfg,
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "", clip }),
    latent_image: Nodes.EmptyLatentImage({
      width: 1024,
      height: 1024
    })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    picture: Nodes.SaveImage({ images, filename_prefix: name })
  }).workflow
}

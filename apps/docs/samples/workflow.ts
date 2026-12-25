import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
const prompt = Nodes.CLIPTextEncode({ text: "a lighthouse in a storm", clip })
const avoid = Nodes.CLIPTextEncode({ text: "blurry, low contrast", clip })
const latent = Nodes.KSampler({
  model,
  seed: 42,
  steps: 28,
  cfg: 6.5,
  sampler_name: "dpmpp_2m",
  scheduler: "karras",
  positive: prompt,
  negative: avoid,
  latent_image: Nodes.EmptyLatentImage({ width: 832, height: 1216 })
})
const images = Nodes.VAEDecode({ samples: latent, vae })

export const { workflow, ids } = Graph.compile({
  picture: Nodes.SaveImage({ images, filename_prefix: "lighthouse" })
})

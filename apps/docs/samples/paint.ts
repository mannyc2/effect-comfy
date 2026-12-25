import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
const samples = Nodes.KSampler({
  model,
  seed: 42,
  steps: 28,
  cfg: 6.5,
  sampler_name: "dpmpp_2m",
  scheduler: "karras",
  positive: Nodes.CLIPTextEncode({ text: "a lighthouse on a cliff in a storm, lightning, night", clip }, "Prompt"),
  negative: Nodes.CLIPTextEncode({ text: "blurry, low contrast", clip }, "Avoid"),
  latent_image: Nodes.EmptyLatentImage({ width: 1024, height: 1024 }, "Size")
})

export const { workflow } = Graph.compile({
  picture: Nodes.SaveImage({ images: Nodes.VAEDecode({ samples, vae }) })
})

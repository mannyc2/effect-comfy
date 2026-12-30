import { Schema } from "effect"
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** What a picture shows, and its size in pixels. */
export const Job = Schema.Struct({
  text: Schema.String,
  width: Schema.Int,
  height: Schema.Int
})
export type Job = typeof Job.Type

export const workflowOf = ({ height, text, width }: Job) => {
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
    picture: Nodes.SaveImage({ images, filename_prefix: "night" })
  }).workflow
}

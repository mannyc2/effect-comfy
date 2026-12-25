import { Schema } from "effect"
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** What a poster shows, and its size in pixels. */
export const Poster = Schema.Struct({
  text: Schema.String,
  width: Schema.Int,
  height: Schema.Int
})

export const workflowOf = (poster: typeof Poster.Type) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "flux1-schnell-fp8.safetensors"
  })
  const latent = Nodes.KSampler({
    model,
    steps: 4,
    cfg: 1,
    scheduler: "simple",
    positive: Nodes.CLIPTextEncode({ text: poster.text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "", clip }),
    latent_image: Nodes.EmptySD3LatentImage({
      width: poster.width,
      height: poster.height
    })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    poster: Nodes.SaveImage({ images, filename_prefix: "poster" })
  }).workflow
}

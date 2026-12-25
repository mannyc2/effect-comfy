import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** A picture of what the text says. */
export const picture = (text: string, steps = 20) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "sd_xl_base_1.0.safetensors"
  })
  const latent = Nodes.KSampler({
    model,
    steps,
    positive: Nodes.CLIPTextEncode({ text, clip }, "Positive"),
    negative: Nodes.CLIPTextEncode(
      { text: "blurry", clip },
      "Negative"
    ),
    latent_image: Nodes.EmptyLatentImage({
      width: 1024,
      height: 1024
    })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    picture: Nodes.SaveImage({ images, filename_prefix: "picture" })
  }).workflow
}

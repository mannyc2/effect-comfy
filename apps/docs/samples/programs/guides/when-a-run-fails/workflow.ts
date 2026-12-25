import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/** A square picture of a lighthouse, by the checkpoint `model`. */
export const lighthouse = (model: string, size: number) => {
  const [unet, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: model
  })
  const latent = Nodes.KSampler({
    model: unet,
    positive: Nodes.CLIPTextEncode({
      text: "a lighthouse in a storm",
      clip
    }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }),
    latent_image: Nodes.EmptyLatentImage({
      width: size,
      height: size
    })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    picture: Nodes.SaveImage({ images, filename_prefix: "storm" })
  }).workflow
}

// @name picture.ts
// @graph
// oxlint-disable effecttsgo/global-json -- it was compiled a line before, and is to be read as anyone writes JSON
import { NodeRuntime } from "@effect/platform-node"
import { Console } from "effect"
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

const picture = (text: string) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "sd_xl_base_1.0.safetensors"
  })
  const latent = Nodes.KSampler({
    model,
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "blurry", clip }),
    latent_image: Nodes.EmptyLatentImage({
      width: 1024,
      height: 1024
    })
  })
  const images = Nodes.VAEDecode({ samples: latent, vae })
  return Graph.compile({
    picture: Nodes.SaveImage({ images })
  })
}

const { workflow } = picture("a cabin in the snow")

Console.log(JSON.stringify(workflow, null, 2)).pipe(
  NodeRuntime.runMain
)

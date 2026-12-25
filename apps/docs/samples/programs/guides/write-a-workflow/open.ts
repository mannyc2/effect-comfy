// @name picture.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Comfy } from "./comfy.ts"
import * as Nodes from "./nodes.ts"

const picture = (text: string, scale?: number) => {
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
  const larger =
    scale &&
    Nodes.ImageScaleBy({
      image: images,
      upscale_method: "lanczos",
      scale_by: scale
    })
  return Graph.compile({
    picture: Nodes.SaveImage({ images }),
    print: larger
      ? Nodes.SaveImage({ images: larger, filename_prefix: "print" })
      : undefined
  })
}

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const { workflow } = picture("a cabin in the snow", 2)
  const info = yield* comfy("GetObjectInfo", {})
  const file = yield* EditorWorkflow.fromApi(
    workflow,
    NodeSpec.fromObjectInfo(info)
  )
  const saved = yield* comfy("SaveWorkflow", {
    path: ComfySchema.WorkflowPath.make("cabin.json"),
    workflow: file,
    overwrite: true
  })
  yield* Console.log("saved as", saved.path)
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)

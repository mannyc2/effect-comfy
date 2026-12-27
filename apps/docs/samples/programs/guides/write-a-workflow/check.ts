// @name picture.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyPreflight } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { WorkflowProblem } from "effect-comfy/workflow"
import { Comfy } from "./comfy.ts"
import * as Nodes from "./nodes.ts"

const picture = (text: string) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
    ckpt_name: "sd_xl_base.safetensors"
  })
  const latent = Nodes.KSampler({
    model,
    denoise: 1.5,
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

const program = Effect.gen(function* () {
  const { workflow } = picture("a cabin in the snow")
  const { problems } = yield* ComfyPreflight.check(workflow)
  for (const problem of problems) {
    yield* Console.log(WorkflowProblem.describe(problem))
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)

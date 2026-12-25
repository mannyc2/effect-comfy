// @name picture.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { Comfy } from "./comfy.ts"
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

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  for (const text of ["a cabin in the snow", "a cactus at dusk"]) {
    const { workflow } = picture(text)
    const outputs = yield* ComfySchema.outputsOf(
      comfy("Run", { workflow })
    )
    const [image] = ComfySchema.imagesOf(outputs)
    yield* Console.log(text, "is", image?.filename)
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)

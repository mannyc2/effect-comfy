// @name picture.ts
// @open comfy.ts
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { Comfy } from "./comfy.ts"
import * as Nodes from "./nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
const latent = Nodes.KSampler({
  model,
  seed: 42,
  steps: 20,
  cfg: 6.5,
  sampler_name: "dpmpp_2m",
  scheduler: "karras",
  positive: Nodes.CLIPTextEncode({
    text: "a lighthouse in a storm",
    clip
  }),
  negative: Nodes.CLIPTextEncode({
    text: "blurry, low contrast",
    clip
  }),
  latent_image: Nodes.EmptyLatentImage({ width: 1024, height: 1024 })
})
const images = Nodes.VAEDecode({ samples: latent, vae })
const { workflow } = Graph.compile({
  picture: Nodes.SaveImage({ images, filename_prefix: "lighthouse" })
})

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const run = comfy("Run", { workflow })
  const outputs = yield* ComfySchema.outputsOf(run)
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

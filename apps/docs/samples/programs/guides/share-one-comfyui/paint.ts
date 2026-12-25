// @open comfy.ts
// @beside guides/share-one-comfyui/host
// @env COMFY_HOST_TOKEN a-long-secret
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("a galaxy in a bottle on the beach")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const run = comfy("Run", { workflow })

  const outputs = yield* ComfySchema.outputsOf(run)
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
    yield* Console.log("saved", image.filename)
  }
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

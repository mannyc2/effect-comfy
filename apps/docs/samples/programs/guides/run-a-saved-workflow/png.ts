// @name postcard.ts
// @graph
// @file boat.png /data/files/boat.png
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { PngMetadata } from "effect-comfy/workflow"
import { Comfy } from "./comfy.ts"

const again = Effect.fn(function* (file: string, text: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const workflow = yield* PngMetadata.workflow(
    yield* fs.readFile(file)
  )
  const run = comfy("RunTemplate", {
    source: ComfySchema.TemplateSource.cases.Inline.make({
      workflow
    }),
    params: { "Positive.text": text }
  })
  const outputs = yield* ComfySchema.outputsOf(run)
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

const program = again("boat.png", "a cactus at dusk")

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

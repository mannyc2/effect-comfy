// @name postcard.ts
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

const postcard = Effect.fn(function* (text: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const run = comfy("RunTemplate", {
    source,
    params: { "Positive.text": text },
    randomizeSeeds: true
  })
  const outputs = yield* ComfySchema.outputsOf(run)
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

const program = Effect.gen(function* () {
  yield* postcard("a red sailboat at sunset")
  yield* postcard("a lighthouse in a storm")
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

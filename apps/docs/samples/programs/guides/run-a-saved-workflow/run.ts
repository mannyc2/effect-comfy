// @name postcard.ts
// @graph
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const run = comfy("RunTemplate", {
    source,
    params: { "Positive.text": "a red sailboat at sunset" }
  })
  const outputs = yield* ComfySchema.outputsOf(run)
  for (const image of ComfySchema.imagesOf(outputs)) {
    yield* Console.log(image.filename)
  }
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)

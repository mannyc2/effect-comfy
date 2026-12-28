// @name poster.ts
// @file poster.json /data/files/poster.json
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Schema } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { ApiWorkflow } from "effect-comfy/workflow"
import { Comfy } from "./comfy.ts"

const readWorkflow = Schema.decodeEffect(
  Schema.fromJsonString(ApiWorkflow.ApiWorkflow)
)

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const json = yield* fs.readFileString("poster.json")
  const poster = yield* readWorkflow(json)

  const [prompt] = yield* Effect.fromResult(
    ApiWorkflow.findSingle(poster, { title: "Positive" })
  )
  const [sampler] = yield* Effect.fromResult(
    ApiWorkflow.findSingle(poster, { classType: "KSampler" })
  )
  const workflow = yield* Effect.fromResult(
    ApiWorkflow.patch(poster, {
      [prompt]: { inputs: { text: "a cactus at dusk" } },
      [sampler]: { inputs: { seed: 11, steps: 30 } }
    })
  )

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  for (const image of ComfySchema.imagesOf(outputs)) {
    yield* Console.log(image.filename)
  }
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

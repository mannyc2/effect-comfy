// @name poster.ts
// @file poster.json /data/files/poster.json
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Schema } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { ApiWorkflow } from "effect-comfy/workflow"
import { Comfy } from "./comfy.ts"
import * as Nodes from "./nodes.ts"

const readWorkflow = Schema.decodeEffect(
  Schema.fromJsonString(ApiWorkflow.ApiWorkflow)
)

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const json = yield* fs.readFileString("poster.json")
  const poster = yield* readWorkflow(json)

  const loader = yield* Effect.fromResult(
    Graph.findSingle(poster, Nodes.CheckpointLoaderSimple)
  )
  const workflow = Graph.build(
    (graph) => {
      const lora = graph.add(Nodes.LoraLoader, {
        model: loader.MODEL,
        clip: loader.CLIP,
        lora_name: "ink-wash.safetensors"
      })
      graph.replaceUses(loader.MODEL, lora.MODEL)
      graph.replaceUses(loader.CLIP, lora.CLIP)
    },
    { onto: poster }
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

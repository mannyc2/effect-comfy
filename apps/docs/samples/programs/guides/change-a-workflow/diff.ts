// @name poster.ts
// @file poster.json /data/files/poster.json
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Console, Effect, FileSystem, Schema } from "effect"
import { Graph } from "effect-comfy/graph"
import { ApiWorkflow } from "effect-comfy/workflow"
import * as Nodes from "./nodes.ts"

const readWorkflow = Schema.decodeEffect(
  Schema.fromJsonString(ApiWorkflow.ApiWorkflow)
)

const program = Effect.gen(function* () {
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

  const { added, changed } = ApiWorkflow.diff(poster, workflow)
  yield* Console.log("added:", Array.join(added, ", "))
  for (const { before, classType, inputs } of changed) {
    for (const each of inputs) {
      const name = `${before} ${classType}.${each.input}:`
      yield* Console.log(name, each.before, "is now", each.after)
    }
  }
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

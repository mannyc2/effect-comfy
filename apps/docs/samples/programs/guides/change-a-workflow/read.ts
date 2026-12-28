// @name poster.ts
// @file poster.json /data/files/poster.json
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Record, Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"

const readWorkflow = Schema.decodeEffect(
  Schema.fromJsonString(ApiWorkflow.ApiWorkflow)
)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const json = yield* fs.readFileString("poster.json")
  const poster = yield* readWorkflow(json)
  for (const [id, node] of Record.toEntries(poster)) {
    const { class_type: name, _meta: meta } = node
    yield* Console.log(id, name, meta?.title)
  }
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

// @name picture.ts
// @file boxes.json /data/files/boxes.json
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Schema } from "effect"
import { PromptElement } from "effect-comfy/workflow"

const Boxes = Schema.fromJsonString(
  Schema.Array(PromptElement.PromptElement)
)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString("boxes.json")
  const elements = yield* Schema.decodeEffect(Boxes)(text)
  yield* Console.log(elements.length, "boxes are fine")
}).pipe(
  Effect.catchTag("SchemaError", (error) =>
    Console.log(error.message)
  )
)

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

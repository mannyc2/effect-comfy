// @name night.ts
// @file jobs.json /data/files/jobs.json
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Record, Schema } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { Poster, workflowOf } from "./workflow.ts"

const Jobs = Schema.fromJsonString(
  Schema.Record(Schema.String, Poster)
)

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem

  const isLeft = Effect.fn(function* (name: string) {
    return !(yield* fs.exists(`pictures/${name}.png`))
  })

  const paint = Effect.fn(function* (
    name: string,
    poster: typeof Poster.Type
  ) {
    const outputs = yield* ComfySchema.outputsOf(
      comfy("Run", { workflow: workflowOf(poster) })
    )
    for (const image of ComfySchema.imagesOf(outputs)) {
      const bytes = yield* comfy("GetImage", image)
      yield* fs.writeFile(`pictures/${name}.png`, bytes)
    }
    yield* Console.log("made", name)
  })

  const text = yield* fs.readFileString("jobs.json")
  const jobs = yield* Schema.decodeEffect(Jobs)(text)
  const left = yield* Effect.filter(
    Record.toEntries(jobs),
    ([name]) => isLeft(name)
  )
  yield* fs.makeDirectory("pictures", { recursive: true })
  yield* Effect.forEach(left, ([name, poster]) => paint(name, poster))
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

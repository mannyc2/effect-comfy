// @name night.ts
// @file jobs.json /data/files/jobs-large.json
// @open store.ts
// @stop kill 3400 4600
// @talk
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Console,
  Effect,
  FileSystem,
  Layer,
  Record,
  Schema
} from "effect"
import { KeyValueStore } from "effect/persistence"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import * as Store from "./store.ts"
import { Job, workflowOf } from "./workflow.ts"

const Jobs = Schema.fromJsonString(Schema.Record(Schema.String, Job))

const paint = Effect.fn(function* (name: string, job: Job) {
  const comfy = yield* ComfyClient.ComfyClient
  if ((yield* Store.stateOf(name)) !== "left") {
    return
  }
  const promptId = yield* Store.idOf(name)
  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow: workflowOf(job), promptId })
  )
  const [first] = ComfySchema.imagesOf(outputs)
  const image = yield* Effect.fromNullishOr(first)
  yield* Store.finish(name, yield* comfy("GetImage", image))
  yield* Console.log("made", name)
})

const giveUp = Effect.fn(function* (name: string, why: string) {
  yield* Store.finish(name, why)
  yield* Console.error("gave up", name)
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString("jobs.json")
  const jobs = yield* Schema.decodeEffect(Jobs)(text)
  yield* Effect.forEach(
    Record.toEntries(jobs),
    ([name, job]) =>
      Effect.catchTags(paint(name, job), {
        NoSuchElementError: () => giveUp(name, "It saved no picture"),
        PromptValidationError: (error) =>
          giveUp(name, ComfyError.formatValidationError(error)),
        RunFailed: ({ message }) => giveUp(name, message)
      }),
    { concurrency: 2 }
  )
})

const Files = KeyValueStore.layerFileSystem("pictures").pipe(
  Layer.provideMerge(NodeServices.layer)
)

program.pipe(Effect.provide([Comfy, Files]), NodeRuntime.runMain)

// @name paint.ts
// @beside guides/share-one-comfyui/host
// @env COMFY_HOST_TOKEN a-long-secret
// @away studio:8189 2000 3100
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Console,
  Effect,
  FileSystem,
  Predicate,
  Schedule
} from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { picture } from "./workflow.ts"

const workflow = picture("a galaxy in a bottle on the beach")

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const promptId = yield* ComfySchema.randomPromptId
  const run = comfy("Run", { workflow, promptId })

  const outputs = yield* ComfySchema.outputsOf(run).pipe(
    Effect.tapError((error) => Console.error(error.message)),
    Effect.retry({
      while: (error) =>
        Predicate.isTagged(error, "ComfyRequestError") &&
        ComfyError.isTransient(error),
      schedule: Schedule.spaced("1 second"),
      times: 60
    })
  )
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
    yield* Console.log("saved", image.filename)
  }
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

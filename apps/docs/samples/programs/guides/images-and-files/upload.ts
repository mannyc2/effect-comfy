// @name paint.ts
// @file sketch.png /data/files/sketch.png
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { paint } from "./workflow.ts"

const text = "a log cabin in the snow, northern lights"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem

  const sketch = yield* comfy("UploadImage", {
    image: yield* fs.readFile("sketch.png"),
    filename: "sketch.png"
  })
  const { workflow } = paint(ComfySchema.filePath(sketch), text)

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  yield* Console.log(ComfySchema.imagesOf(outputs))
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

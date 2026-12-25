// @name paint.ts
// @file sketch.png /data/files/sketch.png
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem, Stream } from "effect"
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
  const { ids, workflow } = paint(ComfySchema.filePath(sketch), text)

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  const files = ComfySchema.filesOf(outputs, {
    nodeId: ids.painting
  })
  for (const file of files) {
    yield* comfy("GetImageStream", file).pipe(
      Stream.run(fs.sink(file.filename))
    )
  }
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

// @name paint.ts
// @file sketch.png /data/files/sketch.png
// @graph
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, FileSystem, Layer } from "effect"
import { ComfyClient, ComfySchema, ComfyUploads } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { paint } from "./workflow.ts"

const texts = [
  "a log cabin in the snow, northern lights",
  "mountains at night, a planet with rings",
  "mountains in the rain, a rainbow"
]

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const uploads = yield* ComfyUploads.ComfyUploads
  const bytes = yield* fs.readFile("sketch.png")

  const painting = Effect.fn(function* (text: string) {
    const sketch = yield* uploads.upload(bytes)
    const { workflow } = paint(ComfySchema.filePath(sketch), text)
    const outputs = yield* ComfySchema.outputsOf(
      comfy("Run", { workflow })
    )
    const [image] = ComfySchema.imagesOf(outputs)
    yield* Console.log(image?.filename)
  })

  for (const text of texts) {
    yield* uploads.retryStale(painting(text))
  }
})

const Uploads = ComfyUploads.layer.pipe(Layer.provideMerge(Comfy))

program.pipe(
  Effect.provide([Uploads, NodeServices.layer]),
  NodeRuntime.runMain
)

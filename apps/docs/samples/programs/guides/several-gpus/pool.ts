// @name pictures.ts
import {
  NodeRuntime,
  NodeServices,
  NodeSocket
} from "@effect/platform-node"
import { Effect, FileSystem, Layer, Record } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { ComfyBackends, ComfyPool } from "effect-comfy/pool"
import { texts } from "./texts.ts"
import { picture } from "./workflow.ts"

const server = (name: string): ComfyBackends.BackendSpec => ({
  connection: { baseUrl: new URL(`http://${name}:8188`) }
})

const Comfy = ComfyPool.layerComfyClient().pipe(
  Layer.provide(
    ComfyBackends.layer({
      "gpu-0": server("gpu-0"),
      "gpu-1": server("gpu-1")
    })
  ),
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

const paint = Effect.fn(function* (name: string, text: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const workflow = picture(name, text)

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

const program = Effect.forEach(
  Record.toEntries(texts),
  ([name, text]) => paint(name, text),
  { concurrency: 4, discard: true }
)

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

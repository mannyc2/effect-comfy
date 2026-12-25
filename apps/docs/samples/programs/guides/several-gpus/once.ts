// @name pictures.ts
// @away gpu-1:8188 1000 3500
import {
  NodeRuntime,
  NodeServices,
  NodeSocket
} from "@effect/platform-node"
import {
  Console,
  Effect,
  FileSystem,
  Layer,
  Predicate,
  Record,
  Schedule
} from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { ComfyBackends, ComfyPool } from "effect-comfy/pool"
import { texts } from "./texts.ts"
import { picture } from "./workflow.ts"

const server = (name: string): ComfyBackends.BackendSpec => ({
  connection: {
    baseUrl: new URL(`http://${name}:8188`),
    connectTimeout: "1 second",
    checkAfter: "500 millis",
    unreachableAfter: "1 second"
  }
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

const paint = Effect.fn(function* (
  name: string,
  text: string,
  promptId: ComfySchema.PromptId
) {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const workflow = picture(name, text)

  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow, promptId })
  )
  for (const image of ComfySchema.imagesOf(outputs)) {
    const bytes = yield* comfy("GetImage", image)
    yield* fs.writeFile(image.filename, bytes)
  }
})

const program = Effect.forEach(
  Record.toEntries(texts),
  Effect.fnUntraced(function* ([name, text]) {
    const promptId = yield* ComfySchema.randomPromptId
    yield* paint(name, text, promptId).pipe(
      Effect.tapError((error) =>
        Console.error(`${name}: ${error.message}`)
      ),
      Effect.retry({
        while: (error) =>
          Predicate.isTagged(error, "ComfyRequestError") &&
          ComfyError.isTransient(error),
        schedule: Schedule.spaced("1 second"),
        times: 10
      })
    )
  }),
  { concurrency: 4, discard: true }
)

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Effect, FileSystem, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { workflow } from "./workflow.ts"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
  for (const file of ComfySchema.filesOf(outputs, { type: "output" })) {
    yield* fs.writeFile(file.filename, yield* comfy("GetImage", file))
  }
})

const Comfy = ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") }).pipe(
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
)

program.pipe(Effect.provide([Comfy, NodeServices.layer]), NodeRuntime.runMain)

// @name picture.ts
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Console, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const { devices, system } = yield* comfy("GetSystemStats")
  yield* Console.log("ComfyUI", system.comfyui_version)
  for (const { name } of devices) {
    yield* Console.log(name)
  }
})

const Comfy = ComfyClient.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
}).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)

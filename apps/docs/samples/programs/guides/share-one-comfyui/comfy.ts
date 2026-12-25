import { NodeSocket } from "@effect/platform-node"
import { Config, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"

export const Comfy = Layer.unwrap(
  Effect.gen(function* () {
    const token = yield* Config.Redacted("COMFY_HOST_TOKEN")
    return ComfyClient.layerRemote({
      url: "ws://studio:8189/rpc",
      token
    })
  })
).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

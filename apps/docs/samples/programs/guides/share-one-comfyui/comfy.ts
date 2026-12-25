import { NodeSocket } from "@effect/platform-node"
import { Config, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"

export const Comfy = Layer.unwrap(
  Effect.map(Config.Redacted("COMFY_HOST_TOKEN"), (token) =>
    ComfyClient.layerRemote({ url: "ws://studio:8189/rpc", token })
  )
).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

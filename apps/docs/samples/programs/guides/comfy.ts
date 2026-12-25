import { NodeSocket } from "@effect/platform-node"
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"

export const Comfy = ComfyClient.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
}).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

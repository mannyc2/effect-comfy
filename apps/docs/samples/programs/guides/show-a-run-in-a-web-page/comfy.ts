import { NodeSocket } from "@effect/platform-node"
import { Layer, ManagedRuntime } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"

const Comfy = ComfyClient.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
}).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

/** Runs effects for the functions of a web server. */
export const runtime = ManagedRuntime.make(Comfy)

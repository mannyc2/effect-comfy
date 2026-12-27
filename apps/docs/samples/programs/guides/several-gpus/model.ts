// @name pictures.ts
import {
  NodeRuntime,
  NodeServices,
  NodeSocket
} from "@effect/platform-node"
import { Array, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter
} from "effect-comfy/pool"
import { paint } from "./paint.ts"
import { texts } from "./texts.ts"

const server = (name: string): ComfyBackends.BackendSpec => ({
  connection: { baseUrl: new URL(`http://${name}:8188`) }
})

const Comfy = ComfyPool.layerComfyClient({
  router: ComfyRouter.consistentHash()
}).pipe(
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

const names = ["sail", "cabin"] as const
const models = ["flux", "sdxl"] as const

const program = Effect.forEach(
  Array.cartesian(names, models),
  ([name, model]) => paint(`${name}-${model}`, texts[name], model),
  { concurrency: 4, discard: true }
)

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

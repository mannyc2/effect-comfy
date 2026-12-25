// @name pictures.ts
import {
  NodeRuntime,
  NodeServices,
  NodeSocket
} from "@effect/platform-node"
import { Array, Console, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient } from "effect-comfy"
import {
  ComfyBackends,
  ComfyPool,
  PoolRouting
} from "effect-comfy/pool"
import { paint } from "./paint.ts"
import { texts } from "./texts.ts"

const server = (
  name: string,
  tags: ReadonlyArray<string>
): ComfyBackends.BackendSpec => ({
  connection: { baseUrl: new URL(`http://${name}:8188`) },
  tags
})

const Comfy = ComfyPool.layerComfyClient().pipe(
  Layer.provide(
    ComfyBackends.layer({
      "gpu-0": server("gpu-0", ["flux", "sdxl"]),
      "gpu-1": server("gpu-1", ["flux"])
    })
  ),
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

const names = ["sail", "cabin"] as const
const models = ["flux", "sdxl"] as const

const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  for (const id of ["gpu-0", "gpu-1"]) {
    const { devices } = yield* comfy("GetSystemStats").pipe(
      PoolRouting.withBackend(id)
    )
    yield* Console.log(id, "has", devices[0]?.name)
  }

  yield* Effect.forEach(
    Array.cartesian(names, models),
    ([name, model]) =>
      paint(`${name}-${model}`, texts[name], model).pipe(
        PoolRouting.withTags([model])
      ),
    { concurrency: 4, discard: true }
  )
})

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

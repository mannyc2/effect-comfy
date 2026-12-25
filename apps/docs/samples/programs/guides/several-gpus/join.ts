// @name pictures.ts
// @away gpu-1:8188 0 2000
import {
  NodeRuntime,
  NodeServices,
  NodeSocket
} from "@effect/platform-node"
import { Console, Effect, Layer, Record } from "effect"
import { FetchHttpClient } from "effect/http"
import {
  ComfyBackends,
  ComfyPool,
  PoolLifecycle,
  PoolSchema
} from "effect-comfy/pool"
import { paint } from "./paint.ts"
import { texts } from "./texts.ts"

const join = Effect.fn(function* (name: string) {
  yield* PoolLifecycle.join(
    PoolSchema.BackendId.make(name),
    { connection: { baseUrl: new URL(`http://${name}:8188`) } },
    { ready: { timeout: "1 hour" } }
  )
  yield* Console.log(name, "takes prompts now")
})

const Servers = Layer.effectDiscard(
  Effect.forEach(["gpu-0", "gpu-1"], (name) =>
    Effect.forkScoped(join(name))
  )
)
const Comfy = ComfyPool.layerComfyClient().pipe(
  Layer.merge(Servers),
  Layer.provide(ComfyBackends.layerDynamic({})),
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

const program = Effect.forEach(
  Record.toEntries(texts),
  ([name, text]) => paint(name, text),
  { concurrency: 4, discard: true }
)

program.pipe(
  Effect.provide([Comfy, NodeServices.layer]),
  NodeRuntime.runMain
)

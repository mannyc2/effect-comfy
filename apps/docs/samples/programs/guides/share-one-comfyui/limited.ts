// @name host.ts
// @caller guides/share-one-comfyui/crowd
// @env COMFY_HOST_TOKEN a-long-secret
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import {
  NodeHttpServer,
  NodeRuntime,
  NodeSocket
} from "@effect/platform-node"
import { Config, Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { ComfyConnection, ComfyHost, RpcGuards } from "effect-comfy"

const Server = NodeHttpServer.layer(createServer, {
  port: 8189,
  host: "0.0.0.0"
})

const Connection = ComfyConnection.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
}).pipe(
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ])
)

const Limit = RpcGuards.layerRateLimit({
  limit: 2,
  window: "1 minute",
  procedures: ["Run", "RunTemplate", "QueuePrompt"]
})

const program = Effect.gen(function* () {
  const token = yield* Config.Redacted("COMFY_HOST_TOKEN")
  const Host = ComfyHost.layer({ token }).pipe(HttpRouter.serve)
  return yield* Host.pipe(
    Layer.provide([Server, Connection, Limit]),
    Layer.launch
  )
})

NodeRuntime.runMain(program)

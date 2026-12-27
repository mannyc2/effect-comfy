// @name host.ts
// @caller guides/share-one-comfyui/app
// @env COMFY_HOST_TOKEN a-long-secret
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import {
  NodeHttpServer,
  NodeRuntime,
  NodeSocket
} from "@effect/platform-node"
import { Config, Effect, Layer, Option } from "effect"
import { FetchHttpClient, Headers, HttpRouter } from "effect/http"
import { ComfyConnection, ComfyHost } from "effect-comfy"

const Host = Layer.unwrap(
  Effect.map(Config.Redacted("COMFY_HOST_TOKEN"), (token) =>
    ComfyHost.layer({
      token,
      healthEndpoints: true,
      rateLimit: {
        limit: 2,
        window: "1 minute",
        procedures: ["Run", "RunTemplate", "QueuePrompt"],
        key: ({ headers }) =>
          Option.getOrElse(
            Headers.get(headers, "x-user"),
            () => "someone"
          )
      }
    })
  )
)
const Connection = ComfyConnection.layer({
  baseUrl: new URL("http://127.0.0.1:8188")
})
const Server = NodeHttpServer.layer(createServer, {
  port: 8189,
  host: "0.0.0.0"
})

HttpRouter.serve(Host).pipe(
  Layer.provide([Connection, Server]),
  Layer.provide([
    FetchHttpClient.layer,
    NodeSocket.layerWebSocketConstructor
  ]),
  Layer.launch,
  NodeRuntime.runMain
)

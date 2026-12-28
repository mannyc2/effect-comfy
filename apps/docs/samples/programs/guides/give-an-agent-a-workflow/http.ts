// @name server.ts
// @caller guides/give-an-agent-a-workflow/far
// @env POSTCARDS_TOKEN a-long-secret
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Config, Effect, Layer, Redacted } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse
} from "effect/http"
import { Comfy } from "./comfy.ts"
import { Tools } from "./tool.ts"

const Mcp = McpServer.layerHttp({
  name: "postcards",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
  registrations: Tools
})

const Door = HttpRouter.middleware(
  Effect.gen(function* () {
    const token = yield* Config.Redacted("POSTCARDS_TOKEN")
    return (answer) =>
      Effect.flatMap(
        HttpServerRequest.HttpServerRequest,
        ({ headers }) =>
          headers["authorization"] ===
          `Bearer ${Redacted.value(token)}`
            ? answer
            : Effect.succeed(
                HttpServerResponse.empty({ status: 401 })
              )
      )
  }),
  { global: true }
)

const Server = NodeHttpServer.layer(createServer, {
  port: 3000,
  host: "0.0.0.0"
})

Layer.mergeAll(Mcp, Door).pipe(
  HttpRouter.serve,
  Layer.provide([Comfy, Server]),
  Layer.launch,
  NodeRuntime.runMain
)

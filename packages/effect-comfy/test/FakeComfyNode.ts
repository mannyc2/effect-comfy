/**
 * The fake ComfyUI on Node's HTTP server, listening on a free port, with
 * Node's WebSocket for the tests' own clients, which send headers.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { Layer } from "effect"
import { FakeComfy } from "../src/testing/index.ts"

export const FakeComfyNode = FakeComfy.layer.pipe(
  Layer.provideMerge(
    Layer.merge(
      NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }),
      NodeSocket.layerWebSocketConstructor
    )
  )
)

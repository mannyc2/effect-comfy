// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer } from "@effect/platform-node"
import type * as Cli from "../src/Cli.ts"

/** Node HTTP server layer bound to an ephemeral port with the requested host and WebSocket payload cap. */
export const nodeServer = ({ host, maxPayload }: Pick<Cli.Address, "host" | "maxPayload">) =>
  NodeHttpServer.layer(createServer, { port: 0, host, websocket: { maxPayload } })

/** Node HTTP server layer listening on 127.0.0.1 with an ephemeral port. */
export const ephemeralLoopbackServer = (maxPayload?: number) =>
  NodeHttpServer.layer(createServer, {
    port: 0,
    host: "127.0.0.1",
    ...(maxPayload === undefined ? {} : { websocket: { maxPayload } })
  })

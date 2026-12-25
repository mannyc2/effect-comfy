#!/usr/bin/env node
/**
 * The `comfy` binary: `Cli` on Node's platform services.
 *
 * @since 0.0.0
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the composition root picks Node's HTTP server
import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Effect, Layer, Logger, Stdio } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { RunRecords } from "effect-comfy/records"
import * as Cli from "./Cli.ts"
import { version } from "./internal/version.ts"

const Platform = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  NodeSocket.layerWebSocketConstructor,
  SecureRandom.layerWebCrypto,
  // stdout carries JSON and the MCP protocol, so logs go to stderr.
  Layer.succeed(Logger.LogToStderr, true)
)

const comfy = Cli.run({
  version,
  server: ({ port, host, maxPayload }) => NodeHttpServer.layer(createServer, { port, host, websocket: { maxPayload } }),
  client: Cli.layerClient,
  logClient: Cli.layerLogClient,
  connection: Cli.layerConnection,
  records: RunRecords.layer
})

Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  return yield* comfy(yield* stdio.args)
}).pipe(Effect.provide(Platform), NodeRuntime.runMain)

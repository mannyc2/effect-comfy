#!/usr/bin/env node
/**
 * The `comfy` binary: `Cli` on Node's platform services.
 *
 * @since 0.0.0
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the composition root picks Node's HTTP server
import { createServer } from "node:http"
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Stdio } from "effect"
import { RunRecords } from "effect-comfy/records"
import * as Cli from "./Cli.ts"
import * as Client from "./internal/client.ts"
import { runMain } from "./internal/runMain.ts"
import { version } from "./internal/version.ts"

const comfy = Cli.run({
  version,
  server: ({ port, host, maxPayload }) => NodeHttpServer.layer(createServer, { port, host, websocket: { maxPayload } }),
  client: Client.layerClient,
  logClient: Client.layerLogClient,
  connection: Client.layerConnection,
  records: RunRecords.layer,
  notes: Client.layerNotes
})

runMain(
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    return yield* comfy(yield* stdio.args)
  })
)

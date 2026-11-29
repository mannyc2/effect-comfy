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
import * as Cli from "./Cli.ts"

const version = "0.0.0"

const Platform = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  NodeSocket.layerWebSocketConstructor,
  SecureRandom.layerWebCrypto,
  // stdout carries JSON and the MCP protocol, so logs go to stderr.
  Layer.succeed(Logger.LogToStderr, true)
)

const comfy = Cli.run({ version, server: ({ port, host }) => NodeHttpServer.layer(createServer, { port, host }) })

// oxlint-disable-next-line effecttsgo/unstable-api-usage -- Stdio holds the process arguments
Stdio.Stdio.pipe(
  Effect.flatMap((stdio) => stdio.args),
  Effect.flatMap(comfy),
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this is the entry point
  Effect.provide(Cli.layer.pipe(Layer.provideMerge(Platform))),
  NodeRuntime.runMain
)

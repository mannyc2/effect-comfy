/**
 * Node's services, for the programs in this package.
 *
 * Each part of `@effect/platform-node` is imported by itself, because its index
 * also loads a Redis client, which doubles the files `liveTypesMain.ts` has to load.
 */
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeSocket from "@effect/platform-node/NodeSocket"
import { Layer, Logger } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"

export const layer = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  NodeSocket.layerWebSocketConstructor,
  SecureRandom.layerWebCrypto,
  // stdout carries JSON, and the MCP and content mapper protocols, so logs go to stderr.
  Layer.succeed(Logger.LogToStderr, true)
)

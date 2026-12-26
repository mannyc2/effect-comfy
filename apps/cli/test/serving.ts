/** `comfy serve` as a user starts it, in front of fake ComfyUIs. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, ConfigProvider, Context, Effect, Layer, Logger, Schedule, String } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyConnection } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import * as Client from "../src/internal/client.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

export const BaseEnv = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeSocket.layerWebSocketConstructor,
  NodeServices.layer,
  TestConsole.layer,
  SecureRandom.layerWebCrypto,
  Layer.succeed(Logger.LogToStderr, true)
)

/** The `comfy` command. Its server listens on a free port, whatever `--port` says. */
export const configured = Cli.run({
  version: "0.0.0",
  server: ({ host, maxPayload }) => nodeServer({ host, maxPayload }),
  client: Client.layerClient,
  logClient: Client.layerLogClient,
  connection: Client.layerConnection
})

/** Runs a command with these environment variables and no others. */
export const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

export const makeFakeBackend = Layer.build(
  FakeComfy.layer.pipe(Layer.provide(ephemeralLoopbackServer()), Layer.provide(NodeSocket.layerWebSocketConstructor))
).pipe(
  Effect.map((ctx) => ({
    fake: Context.get(ctx, FakeComfy.Fake),
    connection: Context.get(ctx, ComfyConnection.ComfyConnection)
  }))
)

export const stdoutLines = Effect.map(TestConsole.logLines, (lines) => Array.map(lines, (line) => String.String(line)))
export const stderrLines = Effect.map(TestConsole.errorLines, (lines) =>
  Array.map(lines, (line) => String.String(line))
)

/** Where the `comfy serve` that started after `fromIndex` lines of stderr answers, once it does. */
export const awaitRpcUrl = (fromIndex: number) =>
  stderrLines.pipe(
    Effect.flatMap((lines) =>
      Effect.fromOption(
        Array.findFirst(Array.drop(lines, fromIndex), (line) => String.startsWith(line, "comfy serve: RPC at "))
      )
    ),
    Effect.map((line) => String.replace(line, "comfy serve: RPC at ", "")),
    Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
    TestClock.withLive
  )

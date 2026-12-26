/**
 * Which ComfyUI a command reaches: the one on this computer, or one behind the
 * host at `COMFY_HOST_URL`. A command that is meant for another must not do its
 * work here.
 */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, ConfigProvider, Effect, Fiber, FileSystem, Formatter, Layer, Schedule, Stream, String } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyConnection } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy, Samples } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import * as Client from "../src/internal/client.ts"
import { MissingHostUrl } from "../src/internal/config.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

const Env = FakeComfy.layer.pipe(
  Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor)),
  Layer.provideMerge(
    Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto)
  )
)

// `comfy` as the binary runs it, with the environment variables `variables`.
const comfy = (args: ReadonlyArray<string>, variables: Record<string, string>) =>
  Cli.run({
    version: "0.0.0",
    server: ({ host, maxPayload }) => nodeServer({ host, maxPayload }),
    client: Client.layerClient,
    logClient: Client.layerLogClient,
    connection: Client.layerConnection
  })(args).pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(variables)))

const printed = (lines: Effect.Effect<ReadonlyArray<unknown>>) =>
  Effect.map(lines, (all) =>
    Array.join(
      Array.map(all, (line) => String.String(line)),
      "\n"
    )
  )

// What the fake was asked to do with its queue.
const queueCalls = Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted("/queue"))

const here = Effect.map(ComfyConnection.ComfyConnection, ({ baseUrl }) => ({ COMFYUI_URL: baseUrl.href }))

// `comfy serve` for the test's one ComfyUI, with what a client needs to reach it.
const serving = Effect.fnUntraced(function* (variables: Record<string, string> = {}) {
  yield* Effect.forkScoped(comfy(["serve"], { ...(yield* here), COMFY_HOST_TOKEN: "user", ...variables }))
  const announced = /^comfy serve: RPC at (.*)$/m
  const line = yield* printed(TestConsole.errorLines).pipe(
    Effect.flatMap((text) => Effect.fromNullishOr(announced.exec(text)?.[1])),
    Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
    TestClock.withLive
  )
  return { COMFY_HOST_URL: line, COMFY_HOST_TOKEN: "user" }
})

layer(Env, { buildPerTest: true })("Without COMFY_HOST_URL", (test) => {
  test.effect.each([
    [["clear-queue", "--yes", "--backend", "gpu-2"], {}, "--backend"],
    [["clear-queue", "--yes", "--tags", "a100"], {}, "--tags"],
    [["clear-queue", "--yes", "--affinity", "flux"], {}, "--affinity"],
    [["clear-queue", "--yes"], { COMFY_BACKEND: "gpu-2" }, "COMFY_BACKEND"],
    [["backends", "list-backends"], {}, "comfy backends"]
  ] as const)("%j is refused rather than sent to the ComfyUI here", ([args, variables, named]) =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(comfy(args, { ...(yield* here), ...variables }))
      assert.instanceOf(refused, MissingHostUrl)
      assert.include(refused.needed, named)
      assert.deepStrictEqual(yield* queueCalls, [])
    })
  )

  test.effect("COMFY_BACKEND is no matter to a command that asks no ComfyUI", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      const save = (name: string, content: unknown) =>
        Effect.as(fs.writeFileString(`${directory}/${name}`, Formatter.formatJson(content)), `${directory}/${name}`)
      const workflow = yield* save("workflow.json", Samples.txt2imgEditor)
      const nodes = yield* save("nodes.json", Samples.objectInfo)
      yield* comfy(["convert", workflow, "--object-info", nodes], { COMFY_BACKEND: "gpu-2" })
      assert.include(yield* printed(TestConsole.logLines), "KSampler")
    }).pipe(Effect.scoped)
  )

  test.effect("a command that names no backend works on the ComfyUI here", () =>
    Effect.gen(function* () {
      yield* comfy(["clear-queue", "--yes"], yield* here)
      assert.lengthOf(yield* queueCalls, 1)
    })
  )
})

layer(Env, { buildPerTest: true })("At a comfy serve of one ComfyUI", (test) => {
  test.effect("a command for a named backend fails, and says that there is one", () =>
    Effect.gen(function* () {
      const host = yield* serving()
      for (const args of [
        ["clear-queue", "--yes", "--backend", "gpu-2"],
        ["backends", "list-backends"]
      ]) {
        assert.instanceOf(yield* Effect.flip(comfy(args, host)), RpcCli.ProcedureFailed)
      }
      const errors = yield* printed(TestConsole.errorLines)
      assert.include(errors, 'Unknown ComfyUI backend \\"gpu-2\\": this host serves a single ComfyUI')
      assert.include(errors, "The ComfyUI host has no cluster procedures: it serves a single ComfyUI")
      assert.deepStrictEqual(yield* queueCalls, [])
    }).pipe(Effect.scoped)
  )

  test.effect("COMFY_HOST_ADMIN_TOKEN, given to both, keeps ComfyUI's log to the admin", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const admin = { COMFY_HOST_ADMIN_TOKEN: "admin" }
      const host = yield* serving(admin)
      const follow = ["subscribe-logs", "--backlog"]
      yield* fake.log("held\n")

      assert.instanceOf(yield* Effect.flip(comfy(follow, host)), RpcCli.ProcedureFailed)
      assert.include(yield* printed(TestConsole.errorLines), "COMFY_HOST_ADMIN_TOKEN")

      const following = yield* Effect.forkChild(comfy(follow, { ...host, ...admin }))
      yield* Stream.runHead(Stream.filter(fake.logSubscribers, (ids) => ids.length > 0))
      yield* printed(TestConsole.logLines).pipe(
        Effect.repeat({ until: (text) => String.includes(text, "held") }),
        TestClock.withLive
      )
      yield* Fiber.interrupt(following)
    }).pipe(Effect.scoped)
  )
})

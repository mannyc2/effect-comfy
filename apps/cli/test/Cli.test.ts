// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Queue,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Sink,
  Stdio,
  Stream,
  String
} from "effect"
import { SecureRandom } from "effect/crypto"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyRpcs, RpcCli } from "effect-comfy"
import * as FakeComfy from "../../../packages/effect-comfy/test/FakeComfy.ts"
import * as Cli from "../src/Cli.ts"

// The client calls the handlers in-process, over the fake's connection.
const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto))
)

const comfy = Cli.run({
  version: "0.0.0",
  server: ({ host }) => NodeHttpServer.layer(createServer, { port: 0, host })
})

const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

const parseEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(ComfyRpcs.RunEvent)))
const parseRunFailed = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(ComfyRpcs.RunFailed)))

const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// The answer to the tools/list request below.
const ToolsListed = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Literal(2),
    result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) })
  })
)
const decodeToolsListed = Schema.decodeUnknownOption(ToolsListed)

/** Writes a workflow file in a temporary directory, which also takes the outputs. */
const workflowFile = Effect.fnUntraced(function* (classType: string) {
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the test writes a workflow file
  const fs = yield* FileSystem.FileSystem
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the test writes a workflow file
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  const file = path.join(directory, "workflow.json")
  yield* fs.writeFileString(file, yield* toJson(workflow(classType)))
  return { directory, file }
})

const stdoutLines = Effect.map(TestConsole.logLines, Array.filter(Predicate.isString))
const stderrLines = Effect.map(TestConsole.errorLines, Array.filter(Predicate.isString))

/** Waits, on the real clock, until a line on stderr matches. */
const awaitStderr = (pattern: RegExp) =>
  stderrLines.pipe(
    Effect.map(Array.findFirst((line) => pattern.test(line))),
    Effect.flatMap(Effect.fromOption),
    Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
    TestClock.withLive
  )

layer(Env, { buildPerTest: true })("comfy", (it) => {
  it.effect("derives a subcommand per procedure", () =>
    Effect.gen(function* () {
      yield* comfy(["get-system-stats"])
      const [line] = yield* stdoutLines
      assert.include(line, FakeComfy.systemStats.devices[0]?.name)
    })
  )

  it.effect("run prints the events of a workflow file and saves its images with --out", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* workflowFile("KSampler")
      yield* comfy(["run", file, "--out", directory])
      const events = yield* Effect.forEach(yield* stdoutLines, (line) => parseEvent(line))
      assert.isTrue(ComfyRpcs.RunEvent.guards.Succeeded(events.at(-1)))
      assert.isTrue(Array.some(events, ComfyRpcs.RunEvent.guards.Progress))
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- reads the saved image
      const fs = yield* FileSystem.FileSystem
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- reads the saved image
      const path = yield* Path.Path
      const saved = path.join(directory, FakeComfy.outputImage.filename)
      assert.deepStrictEqual(yield* fs.readFile(saved), FakeComfy.imageBytes)
      assert.deepStrictEqual(yield* stderrLines, [`saved ${saved}`])
    }).pipe(Effect.scoped)
  )

  it.effect("run prints a failed prompt's error to stderr and fails", () =>
    Effect.gen(function* () {
      const { file } = yield* workflowFile("Fails")
      const error = yield* comfy(["run", file]).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const [line] = yield* stderrLines
      const printed = yield* parseRunFailed(line)
      assert.strictEqual(printed.exceptionType, "torch.OutOfMemoryError")
    }).pipe(Effect.scoped)
  )

  it.effect("serve makes up a token, prints it, and serves the procedures", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkScoped(comfy(["serve"]).pipe(withConfig({})))
      const line = yield* awaitStderr(/^comfy serve: RPC at (\S+), token (\S+) /)
      const [, url = "", token = ""] = /^comfy serve: RPC at (\S+), token (\S+) /.exec(line) ?? []
      assert.strictEqual(token.length, 43)
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url, token: Redacted.make(token) }))
      const stats = yield* Context.get(remote, ComfyClient.ComfyClient)("GetSystemStats", undefined)
      assert.strictEqual(stats.system.os, "posix")
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.scoped)
  )

  it.effect("serve uses COMFY_HOST_TOKEN and does not print it", () =>
    Effect.gen(function* () {
      yield* Effect.forkScoped(comfy(["serve"]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen" })))
      const line = yield* awaitStderr(/^comfy serve: RPC at/)
      assert.isFalse(String.includes("chosen")(line))
      const url = String.replace("comfy serve: RPC at ", "")(line)
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url, token: Redacted.make("chosen") }))
      const queue = yield* Context.get(remote, ComfyClient.ComfyClient)("GetQueue", undefined)
      assert.deepStrictEqual(queue, { running: [], pending: [] })
    }).pipe(Effect.scoped)
  )

  it.effect("mcp serves the tools over stdio", () =>
    Effect.gen(function* () {
      const output = yield* Queue.unbounded<string>()
      const messages = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } }
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" }
      ]
      const stdin = Stream.fromIterable(
        yield* Effect.forEach(messages, (message) => Effect.map(toJson(message), (line) => `${line}\n`))
      ).pipe(Stream.encodeText, Stream.concat(Stream.never))
      // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the MCP server's stdin and stdout
      const stdio = Stdio.make({
        args: Effect.succeed([]),
        stdin,
        stdout: () =>
          Sink.forEach((chunk: string | Uint8Array) =>
            Queue.offer(output, Predicate.isString(chunk) ? chunk : new TextDecoder().decode(chunk))
          ),
        stderr: () => Sink.drain
      })
      yield* Effect.forkScoped(
        // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the MCP server's stdin and stdout
        comfy(["mcp"]).pipe(Effect.provideService(Stdio.Stdio, stdio))
      )
      const listed = yield* Stream.fromQueue(output).pipe(
        Stream.splitLines,
        Stream.map((line) => decodeToolsListed(line)),
        Stream.filter(Option.isSome),
        Stream.runHead,
        TestClock.withLive
      )
      const names = Option.map(Option.flatten(listed), (message) =>
        Array.map(message.result.tools, (tool) => tool.name)
      )
      assert.deepStrictEqual(names, Option.some([...Cli.tools]))
    }).pipe(Effect.scoped)
  )
})

// Runs `comfy get-system-stats` with the client and connection from `Cli.layer`.
const statsThrough = (config: Record<string, string>) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(Cli.layer).pipe(withConfig(config))
    yield* comfy(["get-system-stats"]).pipe(Effect.provideContext(context))
    const [line] = yield* stdoutLines
    return line ?? ""
  }).pipe(Effect.scoped)

layer(Layer.mergeAll(FakeComfy.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto), {
  buildPerTest: true
})("Cli.layer", (it) => {
  it.effect("calls ComfyUI at COMFYUI_URL", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      assert.include(yield* statsThrough({ COMFYUI_URL: baseUrl.href }), "RTX 4090")
    })
  )

  it.effect("gives the client and serve one connection", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const fake = yield* FakeComfy.Fake
      const context = yield* Layer.build(Cli.layer).pipe(withConfig({ COMFYUI_URL: baseUrl.href }))
      const comfyClient = Context.get(context, ComfyClient.ComfyClient)
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      yield* comfyClient("QueuePrompt", { workflow: {} })
      const posts = yield* Ref.get(fake.posts)
      assert.deepInclude(posts.at(-1)?.body, { client_id: connection.clientId })
    }).pipe(Effect.scoped)
  )

  it.effect("calls the host at COMFY_HOST_URL with COMFY_HOST_TOKEN", () =>
    Effect.gen(function* () {
      const url = yield* FakeComfy.hostUrl
      assert.include(yield* statsThrough({ COMFY_HOST_URL: url, COMFY_HOST_TOKEN: "s3cret" }), "RTX 4090")
    })
  )
})

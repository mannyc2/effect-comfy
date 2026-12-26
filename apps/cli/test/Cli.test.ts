import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Config,
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Latch,
  Layer,
  Option,
  Order,
  Path,
  Predicate,
  Queue,
  Record,
  Redacted,
  Runtime,
  Schedule,
  Schema,
  Sink,
  Stdio,
  Stream,
  String
} from "effect"
import { SecureRandom } from "effect/crypto"
import { Cookies, FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { CliError } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { GraphCodegen, NodeCodegen } from "effect-comfy/graph"
import { ApiWorkflow, EditorWorkflow, NodeSpec, Template } from "effect-comfy/workflow"
import * as Cli from "../src/Cli.ts"
import { MissingLocalFile } from "../src/commands/local.ts"
import * as Client from "../src/internal/client.ts"
import { ReadonlyTemplates, readonlyTemplates } from "../src/commands/mcp.ts"
import { exposed, MissingToken, missingToken } from "../src/commands/serve.ts"
import { environment } from "../src/internal/gitIgnore.ts"
import { Unusable } from "../src/internal/unusable.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

// The fake ComfyUI on Node's HTTP server, listening on a free port, with
// Node's WebSocket for the host's clients, which send headers.
const Fake = FakeComfy.layer.pipe(
  Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor))
)

// The client calls the handlers in-process, over the fake's connection.
const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(Fake),
  Layer.provideMerge(
    Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto)
  )
)

const server = ({ host, maxPayload }: Cli.Address) => nodeServer({ host, maxPayload })

// `comfy` with the client and connection each test provides.
const comfy = Cli.run({
  version: "0.0.0",
  server,
  client: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
  logClient: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
  connection: Layer.effect(ComfyConnection.ComfyConnection, Effect.service(ComfyConnection.ComfyConnection))
})

// `comfy` as the binary runs it, configured by the environment variables.
const configured = Cli.run({
  version: "0.0.0",
  server,
  client: Client.layerClient,
  logClient: Client.layerLogClient,
  connection: Client.layerConnection
})

const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

const parseEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent)))
const parseRunFailed = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(ComfyError.RunFailed)))

const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// The answer to the tools/list request below.
const ToolsListed = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Literal(2),
    result: Schema.Struct({
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          annotations: Schema.optional(Schema.Struct({ readOnlyHint: Schema.optional(Schema.Boolean) }))
        })
      )
    })
  })
)
const decodeToolsListed = Schema.decodeUnknownOption(ToolsListed)

const decodeRpcError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Literal(2),
      error: Schema.Struct({ code: Schema.Int, message: Schema.String })
    })
  )
)

/** Writes files in a temporary directory, which also takes the outputs. */
const writeFiles = Effect.fnUntraced(function* (files: Record<string, string | Uint8Array>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  yield* Effect.forEach(
    Record.toEntries(files),
    ([name, content]) =>
      Predicate.isString(content)
        ? fs.writeFileString(path.join(directory, name), content)
        : fs.writeFile(path.join(directory, name), content),
    { discard: true }
  )
  return { directory, file: (name: string) => path.join(directory, name) }
})

/**
 * Runs git in `cwd` and gives what it printed. The tests run in this repo's
 * commit hook too, whose variables would have git work on this repo instead.
 */
const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
    spawner.string(
      ChildProcess.make("git", args, { cwd, env: environment, extendEnv: true, forceKillAfter: "1 second" })
    )
  )

/** Writes a workflow file in a temporary directory, which also takes the outputs. */
const workflowFile = Effect.fnUntraced(function* (classType: string) {
  const { directory, file } = yield* writeFiles({ "workflow.json": yield* toJson(workflow(classType)) })
  return { directory, file: file("workflow.json") }
})

const PostedPrompt = Schema.Struct({ prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode) })

// The inputs of a node in the last prompt queued.
const queuedInputs = (node: string) =>
  Effect.gen(function* () {
    const last = Array.last(yield* (yield* FakeComfy.Fake).posted("/prompt"))
    const { prompt } = yield* Effect.orDie(Schema.decodeUnknownEffect(PostedPrompt)(Option.getOrUndefined(last)))
    return prompt[node]?.inputs ?? {}
  })

const stdoutLines = Effect.map(TestConsole.logLines, (lines) => Array.filter(lines, (line) => Predicate.isString(line)))
const stderrLines = Effect.map(TestConsole.errorLines, (lines) =>
  Array.filter(lines, (line) => Predicate.isString(line))
)

// A client for a ComfyUI that is not there: any call it makes fails.
const Unreachable = ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:1") }).pipe(
  Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
)

/** Runs `comfy` with the client above, so any call to ComfyUI fails. */
const offline = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const context = yield* Layer.build(Unreachable)
  return yield* comfy(args).pipe(
    Effect.provideService(ComfyClient.ComfyClient, Context.get(context, ComfyClient.ComfyClient))
  )
})

/**
 * Runs `comfy` against the fake with a KSampler whose definition fails: ComfyUI
 * then answers 500 about it, and leaves it out of the list of all classes.
 */
const withBrokenKSampler = Effect.fnUntraced(function* (args: ReadonlyArray<string>) {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  const broken: Readonly<Record<string, () => Response>> = {
    "/api/object_info": () => Response.json(Record.remove(Samples.objectInfo, "KSampler")),
    "/api/object_info/KSampler": () => new Response("Server got itself in trouble", { status: 500 })
  }
  const http = HttpClient.transform(yield* HttpClient.HttpClient, (answer, request) =>
    Option.match(Record.get(broken, new URL(request.url).pathname), {
      onNone: () => answer,
      onSome: (own) => Effect.succeed(HttpClientResponse.fromWeb(request, own()))
    })
  )
  const context = yield* Layer.build(
    ComfyClient.layer({ baseUrl }).pipe(
      Layer.provide([Layer.succeed(HttpClient.HttpClient, http), NodeSocket.layerWebSocketConstructor])
    )
  )
  return yield* comfy(args).pipe(
    Effect.provideService(ComfyClient.ComfyClient, Context.get(context, ComfyClient.ComfyClient))
  )
})

const ApiJson = Schema.fromJsonString(Schema.Record(Schema.String, ApiWorkflow.ApiNode))
const decodeApi = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))
const decodeObjectInfo = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)
const decodeNodes = Schema.decodeUnknownEffect(Schema.Struct({ nodes: Schema.Array(Schema.Unknown) }))
const parseConversionFailed = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(EditorWorkflow.ConversionFailed))
)
const parseInvalidWorkflow = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(GraphCodegen.InvalidWorkflow))
)

/** Waits, on the real clock, until a line on stderr matches. */
const awaitStderr = (pattern: RegExp) =>
  stderrLines.pipe(
    Effect.flatMap((lines) => Effect.fromOption(Array.findFirst(lines, (line) => pattern.test(line)))),
    Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
    TestClock.withLive
  )

const parseDescription = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(Template.Description)))
const parseTemplateInvalid = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(Template.TemplateInvalid))
)

const PostedExtra = Schema.Struct({
  extra_data: Schema.Struct({ extra_pnginfo: Schema.Record(Schema.String, Schema.Unknown) })
})

const decodeTemplateTool = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        tools: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            description: Schema.optional(Schema.String),
            inputSchema: Schema.Struct({ properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) })
          })
        )
      })
    })
  )
)

const decodeToolCalled = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      // Only a call that ran to a successful end decodes.
      result: Schema.Struct({
        structuredContent: Schema.Struct({ last: Schema.TaggedStruct("Succeeded", {}) })
      })
    })
  )
)

// A client's first message, with id 1, asking for this protocol version.
const initialize = (protocolVersion: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "0" } }
})

/**
 * Starts `comfy` with these arguments as an MCP server, sends these messages,
 * and returns the line that answers the one with this id.
 */
const mcpReply = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  messages: ReadonlyArray<unknown>,
  id: number
) {
  const output = yield* Queue.unbounded<string>()
  const stdin = Stream.fromIterable(
    yield* Effect.forEach(messages, (message) => Effect.map(toJson(message), (line) => `${line}\n`))
  ).pipe(Stream.encodeText, Stream.concat(Stream.never))
  const stdio = Stdio.make({
    args: Effect.succeed([]),
    stdin,
    stdout: () =>
      Sink.forEach((chunk: string | Uint8Array) =>
        Queue.offer(output, Predicate.isString(chunk) ? chunk : new TextDecoder().decode(chunk))
      ),
    stderr: () => Sink.drain
  })
  const fiber = yield* Effect.forkScoped(comfy(args).pipe(Effect.provideService(Stdio.Stdio, stdio)))
  const answer = yield* Stream.fromQueue(output).pipe(
    Stream.splitLines,
    Stream.filter((line) => String.includes(line, `"id":${id}`)),
    Stream.runHead,
    TestClock.withLive
  )
  yield* Fiber.interrupt(fiber)
  return Option.getOrElse(answer, () => "")
})

/**
 * Starts `comfy` with these arguments as an MCP server, initializes a session,
 * sends one request with id 2, and returns the line that answers it.
 */
const mcpAnswer = (args: ReadonlyArray<string>, request: unknown) =>
  mcpReply(args, [initialize("2025-11-25"), { jsonrpc: "2.0", method: "notifications/initialized" }, request], 2)

const decodeInitialized = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ result: Schema.Struct({ protocolVersion: Schema.String }) }))
)

// A `GetSystemStats` tool result, read from its one text block.
const decodeTextResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        content: Schema.Tuple([
          Schema.Struct({
            text: Schema.fromJsonString(Schema.Struct({ system: Schema.Struct({ comfyui_version: Schema.String }) }))
          })
        ]),
        structuredContent: Schema.optional(Schema.Unknown)
      })
    })
  )
)

layer(Env, { buildPerTest: true })("comfy", (it) => {
  it.effect("derives a subcommand per procedure", () =>
    Effect.gen(function* () {
      yield* comfy(["get-system-stats"])
      const [line] = yield* stdoutLines
      assert.include(line, FakeComfy.systemStats.devices[0]?.name)
    })
  )

  // A routing flag is read before a command's own, so a field of the same name could not be given.
  it.effect("gives no derived command a flag that already routes the call", () =>
    Effect.gen(function* () {
      for (const name of Array.map(Cli.commands, (tag) => String.kebabCase(tag))) {
        yield* comfy([name, "--help"])
        const help = (yield* stdoutLines).at(-1) ?? ""
        for (const flag of ["--backend", "--tags", "--affinity"]) {
          const listed = Array.filter(String.split(help, /\s+/), (word) => word === flag)
          assert.lengthOf(listed, 1, `${name} ${flag}`)
        }
      }
    })
  )

  it.effect("run prints the events of a workflow file and saves its images with --out", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* workflowFile("KSampler")
      yield* comfy(["run", file, "--out", directory])
      const events = yield* Effect.forEach(yield* stdoutLines, (line) => parseEvent(line))
      assert.isTrue(ComfySchema.RunEvent.guards.Succeeded(events.at(-1)))
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Progress(event)))
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const saved = path.join(directory, FakeComfy.outputImage.filename)
      assert.deepStrictEqual(yield* fs.readFile(saved), FakeComfy.imageBytes)
      assert.deepStrictEqual(yield* stderrLines, [`saved ${saved}`])
    }).pipe(Effect.scoped)
  )

  it.effect("run makes the --out directory, and its parents, before it queues the prompt", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { directory, file } = yield* workflowFile("KSampler")
      const out = path.join(directory, "images", "today")
      yield* comfy(["run", file, "--out", out])
      assert.deepStrictEqual(yield* fs.readFile(path.join(out, FakeComfy.outputImage.filename)), FakeComfy.imageBytes)

      // Made though the prompt failed, so it was made before the prompt ran.
      const failing = yield* workflowFile("Fails")
      const unused = path.join(failing.directory, "unused")
      yield* comfy(["run", failing.file, "--out", unused]).pipe(Effect.flip)
      assert.deepStrictEqual(yield* fs.readDirectory(unused), [])
    }).pipe(Effect.scoped)
  )

  it.effect("says where nothing answered, without the address's login", () =>
    Effect.gen(function* () {
      const last = Effect.map(stderrLines, (lines) => Array.last(lines))
      const failing = (config: Readonly<Record<string, string>>) =>
        Effect.andThen(
          Effect.flip(offline(["get-queue"])).pipe(withConfig(config)),
          Effect.map(last, (line) => Option.getOrUndefined(line))
        )
      const answered = "Start it there, or set COMFYUI_URL to the address it runs at. Add --log-level debug to see why."
      assert.strictEqual(yield* failing({}), `No answer from ComfyUI at http://127.0.0.1:8188/. ${answered}`)
      assert.strictEqual(
        yield* failing({ COMFYUI_URL: "http://ann:secret@gpu.test:8188/comfy?token=secret" }),
        `No answer from ComfyUI at http://gpu.test:8188/comfy. ${answered}`
      )
      assert.strictEqual(
        yield* failing({ COMFY_HOST_URL: "ws://ann:secret@host.test/rpc" }),
        "No answer from the comfy serve host at ws://host.test/rpc, or from the ComfyUI behind it. COMFY_HOST_URL names the host. Add --log-level debug to see why."
      )
    }).pipe(Effect.scoped)
  )

  it.effect("run says whom it waits for, when ComfyUI does not answer", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = `${yield* fs.makeTempDirectoryScoped()}/fox.json`
      yield* fs.writeFileString(file, yield* toJson(workflow("KSampler")))
      const passing = Effect.forever(Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow))
      yield* Effect.raceFirst(Effect.flip(offline(["run", file])), passing)
      const [waiting, error, where, ...more] = yield* stderrLines
      assert.strictEqual(waiting, "waiting for ComfyUI at http://127.0.0.1:8188/")
      assert.include(error, '"message": "ComfyUI could not be reached"')
      assert.include(where, "No answer from ComfyUI at http://127.0.0.1:8188/.")
      assert.deepStrictEqual(more, [])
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

  it.effect("serve refuses to start without COMFY_HOST_TOKEN, and says how to set one", () =>
    Effect.gen(function* () {
      for (const config of [{}, { COMFY_HOST_TOKEN: "" }]) {
        const error = yield* comfy(["serve"]).pipe(withConfig(config), Effect.flip)
        assert.instanceOf(error, MissingToken)
        assert.strictEqual(error[Runtime.errorReported], false)
      }
      assert.strictEqual(
        Array.length(Array.filter(yield* stderrLines, (line) => String.includes(line, missingToken))),
        2
      )
    }).pipe(Effect.scoped)
  )

  it.effect("serve refuses a token with whitespace at either end, which no caller could send", () =>
    Effect.gen(function* () {
      const error = yield* comfy(["serve"]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen " }), Effect.flip)
      assert.instanceOf(error, Config.ConfigError)
      assert.include(error.message, "COMFY_HOST_TOKEN")
      assert.deepStrictEqual(yield* stderrLines, [])
    }).pipe(Effect.scoped)
  )

  it.effect("serve takes a port from 1 to 65535", () =>
    Effect.gen(function* () {
      for (const port of ["0", "65536", "-1"]) {
        const error = yield* comfy(["serve", "--port", port]).pipe(
          withConfig({ COMFY_HOST_TOKEN: "chosen" }),
          Effect.flip
        )
        assert.instanceOf(error, CliError.ShowHelp)
        assert.isTrue(Array.isReadonlyArrayNonEmpty(error.errors))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("serve warns when it listens where other machines can connect, and not on loopback variants", () =>
    Effect.gen(function* () {
      // The address is only passed on: the server listens on loopback whatever it says.
      const loopback = Cli.run({
        version: "0.0.0",
        server: ({ maxPayload }) => ephemeralLoopbackServer(maxPayload),
        client: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
        logClient: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
        connection: Layer.effect(ComfyConnection.ComfyConnection, Effect.service(ComfyConnection.ComfyConnection))
      })
      const runWithListen = (listen: string) =>
        Effect.gen(function* () {
          const before = (yield* stderrLines).length
          const fiber = yield* Effect.forkScoped(
            loopback(["serve", "--listen", listen]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen" }))
          )
          yield* stderrLines.pipe(
            Effect.flatMap((lines) =>
              Effect.fromOption(
                Array.findFirst(Array.drop(lines, before), (line) => String.startsWith(line, "comfy serve: RPC at"))
              )
            ),
            Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
            TestClock.withLive
          )
          yield* Fiber.interrupt(fiber)
          return Array.drop(yield* stderrLines, before)
        })
      for (const host of ["0.0.0.0", "127.example.com", "::"]) {
        assert.include(yield* runWithListen(host), exposed(host))
      }
      for (const host of ["LOCALHOST", "localhost.", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "127.0.0.2"]) {
        assert.notInclude(yield* runWithListen(host), exposed(host))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("serve rejects --max-payload values below 1, and enforces the WebSocket message limit", () =>
    Effect.gen(function* () {
      for (const limit of ["0", "-1"]) {
        const error = yield* comfy(["serve", "--max-payload", limit]).pipe(
          withConfig({ COMFY_HOST_TOKEN: "chosen" }),
          Effect.flip
        )
        assert.instanceOf(error, CliError.ShowHelp)
        assert.isTrue(Array.isReadonlyArrayNonEmpty(error.errors))
      }
      yield* Effect.forkScoped(
        comfy(["serve", "--max-payload", "1024"]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen" }))
      )
      const line = yield* awaitStderr(/^comfy serve: RPC at/)
      const url = String.replace(line, "comfy serve: RPC at ", "")
      const first = yield* Layer.build(ComfyClient.layerRemote({ url, token: Redacted.make("chosen") }))
      const firstClient = Context.get(first, ComfyClient.ComfyClient)
      const stats = yield* firstClient("GetSystemStats")
      assert.strictEqual(stats.system.os, "posix")

      // A run in flight on the same connection when the oversized message is sent.
      const started = yield* Latch.make()
      const run = yield* Effect.forkScoped(
        Stream.runForEach(firstClient("Run", { workflow: workflow("Busy") }), (event) =>
          ComfySchema.RunEvent.guards.Started(event) ? Latch.open(started) : Effect.void
        )
      )
      yield* Latch.await(started)

      // Oversized message exceeds maxPayload=1024 and fails cleanly without taking down the server.
      const oversized = yield* Effect.flip(
        firstClient("UploadImage", { image: new Uint8Array(2048), filename: "big.bin" })
      )
      assert.instanceOf(oversized, ComfyError.ComfyRequestError)
      // It names the limit rather than calling the host unreachable.
      assert.deepStrictEqual(
        oversized.reason,
        new ComfyError.ErrorStatus({
          status: 413,
          message:
            "The host closed the connection because this request was larger than it accepts; comfy serve sets that limit with --max-payload"
        })
      )
      // The run, which ComfyUI still has, lost its connection and was not refused.
      const lost = yield* Effect.flip(Fiber.join(run))
      assert.instanceOf(lost, ComfyError.ComfyRequestError)
      assert.deepStrictEqual(lost.reason, new ComfyError.ComfyUnreachable({}))
      assert.isTrue(ComfyError.isTransient(lost))

      const second = yield* Layer.build(ComfyClient.layerRemote({ url, token: Redacted.make("chosen") }))
      const after = yield* Context.get(second, ComfyClient.ComfyClient)("GetSystemStats")
      assert.strictEqual(after.system.os, "posix")
    }).pipe(Effect.scoped)
  )

  it.effect("serve serves the procedures with COMFY_HOST_TOKEN, never prints it, and frees its port", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkScoped(comfy(["serve"]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen" })))
      const line = yield* awaitStderr(/^comfy serve: RPC at/)
      assert.isFalse(String.includes(line, "chosen"))
      // Listening on loopback, it has nothing to warn of.
      assert.deepStrictEqual(yield* stderrLines, [line])
      const url = String.replace(line, "comfy serve: RPC at ", "")
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url, token: Redacted.make("chosen") }))
      const stats = yield* Context.get(remote, ComfyClient.ComfyClient)("GetSystemStats")
      assert.strictEqual(stats.system.os, "posix")
      // Any answer means the port is open; a refused connection, that it is closed.
      const http = Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient)
      const listening = http.get(String.replace(url, /^ws/, "http")).pipe(
        Effect.as(true),
        Effect.catchTag("HttpClientError", () => Effect.succeed(false))
      )
      assert.isTrue(yield* listening)
      yield* Fiber.interrupt(fiber)
      assert.isFalse(yield* listening)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "serve lets a browser log in at --session-path and, with --cookie-auth, call /rpc from an origin it allows",
    () =>
      Effect.gen(function* () {
        yield* Effect.forkScoped(
          comfy([
            "serve",
            "--session-path",
            "/session",
            "--cookie-auth",
            "--allowed-origin",
            "https://studio.example"
          ]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen" }))
        )
        const url = String.replace(yield* awaitStderr(/^comfy serve: RPC at/), "comfy serve: RPC at ", "")
        const rpc = String.replace(url, /^ws/, "http")
        const origin = new URL(rpc).origin
        const http = Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient)
        const login = yield* http.execute(
          HttpClientRequest.post(`${origin}/session`).pipe(
            HttpClientRequest.setHeader("origin", origin),
            HttpClientRequest.setHeader("authorization", "Bearer chosen")
          )
        )
        assert.strictEqual(login.status, 204)
        const cookie = Cookies.toCookieHeader(login.cookies)
        // A page on the host's origin, and one on the origin it allows, send the cookie and no token.
        for (const page of [origin, "https://studio.example"]) {
          const browser = yield* Layer.build(ComfyClient.layerRemote({ url, headers: { cookie, origin: page } }))
          const stats = yield* Context.get(browser, ComfyClient.ComfyClient)("GetSystemStats")
          assert.strictEqual(stats.system.os, "posix")
        }
        const elsewhere = yield* http.execute(
          HttpClientRequest.get(rpc).pipe(
            HttpClientRequest.setHeader("origin", "https://elsewhere.example"),
            HttpClientRequest.setHeader("cookie", cookie)
          )
        )
        assert.strictEqual(elsewhere.status, 403)
      }).pipe(Effect.scoped)
  )

  it.effect("serve keeps /rpc closed to the session cookie without --cookie-auth", () =>
    Effect.gen(function* () {
      yield* Effect.forkScoped(
        comfy(["serve", "--session-path", "/session"]).pipe(withConfig({ COMFY_HOST_TOKEN: "chosen" }))
      )
      const url = String.replace(yield* awaitStderr(/^comfy serve: RPC at/), "comfy serve: RPC at ", "")
      const origin = new URL(String.replace(url, /^ws/, "http")).origin
      const http = Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient)
      const login = yield* http.execute(
        HttpClientRequest.post(`${origin}/session`).pipe(
          HttpClientRequest.setHeader("origin", origin),
          HttpClientRequest.setHeader("authorization", "Bearer chosen")
        )
      )
      assert.strictEqual(login.status, 204)
      const browser = yield* Layer.build(
        ComfyClient.layerRemote({ url, headers: { cookie: Cookies.toCookieHeader(login.cookies), origin } })
      )
      const refused = yield* Effect.flip(Context.get(browser, ComfyClient.ComfyClient)("GetSystemStats"))
      assert.instanceOf(refused, ComfyError.ComfyRequestError)
      assert.strictEqual(refused.status, 401)
    }).pipe(Effect.scoped)
  )

  it.effect("serve refuses an --allowed-origin that is not an origin, and a --session-path that is not a path", () =>
    Effect.gen(function* () {
      const notAnOrigin =
        "Schema validation failed: must be an http:// or https:// origin with no path, query or fragment, such as https://app.example.com"
      const notAPath = "Schema validation failed: must be a path such as /session"
      for (const [flag, value, expected] of [
        ["allowed-origin", "https://studio.example/app", notAnOrigin],
        ["allowed-origin", "studio.example", notAnOrigin],
        ["allowed-origin", "ftp://studio.example", notAnOrigin],
        ["session-path", "session", notAPath],
        ["session-path", "/a session", notAPath],
        ["session-path", "/", notAPath]
      ] as const) {
        const error = yield* comfy(["serve", `--${flag}`, value]).pipe(
          withConfig({ COMFY_HOST_TOKEN: "chosen" }),
          Effect.flip
        )
        assert.instanceOf(error, CliError.ShowHelp)
        assert.deepStrictEqual(
          Array.map(error.errors, (cause) =>
            Predicate.isTagged(cause, "InvalidValue") ? [cause.option, cause.value, cause.expected] : [cause.message]
          ),
          [[flag, value, expected]]
        )
      }
    }).pipe(Effect.scoped)
  )

  it.effect("mcp serves the tools over stdio", () =>
    Effect.gen(function* () {
      const listed = yield* mcpAnswer(["mcp"], { jsonrpc: "2.0", id: 2, method: "tools/list" })
      const names = Option.map(decodeToolsListed(listed), (message) =>
        Array.map(message.result.tools, (tool) => tool.name)
      )
      assert.deepStrictEqual(names, Option.some([...Cli.tools]))
    }).pipe(Effect.scoped)
  )

  it.effect("mcp speaks the older protocol versions MCP clients still ask for", () =>
    Effect.gen(function* () {
      for (const version of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]) {
        const answer = yield* mcpReply(["mcp"], [initialize(version)], 1)
        assert.deepStrictEqual(
          Option.map(decodeInitialized(answer), (initialized) => initialized.result.protocolVersion),
          Option.some(version)
        )
      }
      // The oldest has no structured output: the result is the text.
      const called = yield* mcpReply(
        ["mcp"],
        [
          initialize("2024-11-05"),
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "GetSystemStats", arguments: {} } }
        ],
        2
      )
      assert.deepStrictEqual(
        Option.map(decodeTextResult(called), ({ result }) => [
          result.content[0].text.system.comfyui_version,
          result.structuredContent
        ]),
        Option.some([FakeComfy.systemStats.system.comfyui_version, undefined])
      )
    }).pipe(Effect.scoped)
  )

  it.effect("run sets values by name, reading each as its input's type", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2img) })
      yield* comfy(["run", file("txt2img.json"), "--set", "Positive.text=007", "--set", "3.steps=25"])
      const sampler = yield* queuedInputs("3")
      assert.strictEqual(sampler["steps"], 25)
      assert.strictEqual(sampler["seed"], 156680208700286)
      assert.strictEqual((yield* queuedInputs("6"))["text"], "007")
      const events = yield* Effect.forEach(yield* stdoutLines, (line) => parseEvent(line))
      assert.isTrue(ComfySchema.RunEvent.guards.Succeeded(events.at(-1)))
    }).pipe(Effect.scoped)
  )

  it.effect("run sets an input to empty text with --set name=, and splits at the first =", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2img) })
      yield* comfy(["run", file("txt2img.json"), "--set", "Negative.text=", "--set", "Positive.text=a=b"])
      assert.strictEqual((yield* queuedInputs("7"))["text"], "")
      assert.strictEqual((yield* queuedInputs("6"))["text"], "a=b")
      for (const set of ["=a fox", "Positive.text"]) {
        const error = yield* comfy(["run", file("txt2img.json"), "--set", set]).pipe(Effect.flip)
        assert.instanceOf(error, CliError.ShowHelp)
        assert.isTrue(Array.isReadonlyArrayNonEmpty(error.errors))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("run --params lists the inputs and runs nothing", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2img) })
      yield* comfy(["run", file("txt2img.json"), "--params"])
      const description = yield* parseDescription(Array.join(yield* stdoutLines, "\n"))
      assert.include(
        Array.map(description.parameters, (parameter) => parameter.address),
        "6.text"
      )
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/prompt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("run converts a file in the editor format, and reads saved and gallery workflows", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2imgEditor) })
      yield* comfy(["run", file("txt2img.json"), "--set", "Positive.text=a fox"])
      assert.strictEqual((yield* queuedInputs("6"))["text"], "a fox")

      // The saved workflow names its input "prompt" in its settings.
      yield* comfy(["run", "saved:txt2img.json", "--set", "prompt=an owl"])
      assert.strictEqual((yield* queuedInputs("6"))["text"], "an owl")

      yield* comfy(["run", "gallery:comfyui-scaler/scale-photo"])
      assert.deepStrictEqual(yield* queuedInputs("2:4"), {
        image: ["1", 0],
        upscale_method: "area",
        scale_by: 3,
        sharpen: false
      })
    }).pipe(Effect.scoped)
  )

  it.effect("lists, saves, moves and deletes saved workflows, and lists the gallery", () =>
    Effect.gen(function* () {
      yield* comfy(["save-workflow", "--path", "new.json", "--workflow", '{"nodes":[]}', "--yes"])
      yield* comfy(["move-workflow", "--from", "new.json", "--to", "kept/new.json", "--yes"])
      yield* comfy(["delete-workflow", "--path", "api/upscale.json", "--yes"])
      yield* comfy(["list-workflows"])
      yield* comfy(["list-templates"])
      yield* comfy(["search-templates", "--query", "scaling a photo", "--local-only"])
      const lines = yield* stdoutLines
      const [workflows = "", templates = "", found = ""] = Array.takeRight(lines, 3)
      assert.include(workflows, "kept/new.json")
      assert.notInclude(workflows, "api/upscale.json")
      assert.include(templates, "scale-photo")
      assert.include(found, "scale-photo")
      assert.notInclude(found, "Builtin")
    }).pipe(Effect.scoped)
  )

  it.effect("codegen writes the server's node classes, and --check fails once they change", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({})
      const out = file("nodes.ts")
      yield* comfy(["codegen", "--out", out, "--module", "nodes"])
      const source = yield* fs.readFileString(out)
      assert.include(source, 'export const KSampler = Graph.node("KSampler", {')
      assert.include(source, 'comfyui: "0.3.40"')
      assert.notInclude(source, "ExampleDynamic")
      yield* comfy(["codegen", "--out", out, "--module", "nodes", "--check"])

      yield* fs.writeFileString(out, String.replace(source, /KSampler: "[0-9a-f]{8}"/, 'KSampler: "00000000"'))
      const error = yield* Effect.flip(comfy(["codegen", "--out", out, "--check"]))
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 2), [
        `${out} is out of date (changed: KSampler; new on the server: ExampleDynamic, ImageScaleBy); generate it again`,
        `run comfy codegen without --check to write ${out} again`
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("codegen --check says when a file has no hashes it can read, rather than calling every class new", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({ "nodes.ts": "export const KSampler = 1\n" })
      const out = file("nodes.ts")
      const error = yield* Effect.flip(comfy(["codegen", "--out", out, "--check"]))
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const unreadable = [
        `cannot find the hashes in ${out}; generate it again`,
        `run comfy codegen without --check to write ${out} again`
      ]
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 2), unreadable)

      // A formatter that writes single quotes leaves a file --check still reads.
      yield* comfy(["codegen", "--out", out])
      const singleQuoted = String.replaceAll(yield* fs.readFileString(out), '"', "'")
      yield* fs.writeFileString(out, singleQuoted)
      yield* comfy(["codegen", "--out", out, "--check"])

      // A line added to the hashes by hand leaves none it can read.
      yield* fs.writeFileString(out, String.replace(singleQuoted, "hashes: {\n", "hashes: {\n    // regenerated\n"))
      assert.instanceOf(yield* Effect.flip(comfy(["codegen", "--out", out, "--check"])), RpcCli.ProcedureFailed)
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 2), unreadable)
    }).pipe(Effect.scoped)
  )

  it.effect("codegen --classes asks the server for just those classes, and writes the file only when it changes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { classRequests } = yield* FakeComfy.Fake
      const { file } = yield* writeFiles({})
      const out = file("nodes.ts")
      const classes = ["--classes", "SaveImage, KSampler", "--classes", "LoadImage,KSampler"]
      yield* comfy(["codegen", "--out", out, ...classes])
      const source = yield* fs.readFileString(out)
      assert.deepStrictEqual(
        Option.map(NodeCodegen.recordedHashes(source), (hashes) => Record.keys(hashes)),
        Option.some(["KSampler", "LoadImage", "SaveImage"])
      )
      assert.include(source, 'comfyui: "0.3.40"')
      // Each class once, and not the whole node list.
      assert.deepStrictEqual(Array.sort(yield* classRequests, Order.String), ["KSampler", "LoadImage", "SaveImage"])
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 1), [`wrote 3 node classes to ${out}`])

      yield* comfy(["codegen", "--out", out, ...classes])
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 1), [`${out} already holds the 3 node classes`])
      assert.strictEqual(yield* fs.readFileString(out), source)

      yield* comfy(["codegen", "--out", out, ...classes, "--check"])
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 1), [`${out} matches the server's 3 node classes`])
      const error = yield* Effect.flip(comfy(["codegen", "--out", out, "--classes", "KSampler", "--check"]))
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 2), [
        `${out} is out of date (gone from the server: LoadImage, SaveImage); generate it again`,
        `run comfy codegen without --check to write ${out} again`
      ])
      assert.strictEqual((yield* classRequests).length, 10)
    }).pipe(Effect.scoped)
  )

  it.effect("codegen makes --out's folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({})
      const out = file("generated/comfy/nodes.ts")
      yield* comfy(["codegen", "--out", out, "--classes", "KSampler"])
      assert.isTrue(yield* fs.exists(out))
    }).pipe(Effect.scoped)
  )

  it.effect("codegen keeps the classes named of the modules named, and one that has none of them is no mistake", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({})
      const out = file("nodes.ts")
      yield* comfy(["codegen", "--out", out, "--classes", "KSampler", "--module", "nodes", "--module", "comfy_extras"])
      assert.deepStrictEqual(
        Record.keys(Option.getOrThrow(NodeCodegen.recordedHashes(yield* fs.readFileString(out)))),
        ["KSampler"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect.each<readonly [args: ReadonlyArray<string>, reason: string]>([
    [["--classes", " ,"], "--classes and --from-workflows name no node class"],
    [["--module", "comfy_extra"], "--module comfy_extra: none of the 9 node classes is in it"],
    [
      ["--module", "nodes", "--module", "node", "--module", "comfyui-kjnodes"],
      "--module node, comfyui-kjnodes: none of the 9 node classes is in it"
    ]
  ])("codegen %j names no class, so it fails and leaves the file alone", ([args, reason]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({ "nodes.ts": "kept" })
      const error = yield* Effect.flip(comfy(["codegen", "--out", file("nodes.ts"), ...args]))
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual(yield* stderrLines, [reason])
      assert.strictEqual(yield* fs.readFileString(file("nodes.ts")), "kept")
    }).pipe(Effect.scoped)
  )

  it.effect("codegen --from-workflows writes the classes workflows use, in either format or a PNG", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { classRequests } = yield* FakeComfy.Fake
      const { nodes } = yield* decodeNodes(Samples.txt2imgEditor)
      const note = { id: 10, type: "Note", mode: 0, widgets_values: ["the default workflow"] }
      const editor = { ...Samples.txt2imgEditor, nodes: [...nodes, note] }
      const { file } = yield* writeFiles({
        "txt2img.json": yield* toJson(editor),
        "upscale.json": yield* toJson(Samples.upscale),
        "fox.png": Samples.png(Samples.pngText("prompt", yield* toJson(Samples.upscale)))
      })
      const written = Effect.map(fs.readFileString(file("nodes.ts")), (source) =>
        Option.map(NodeCodegen.recordedHashes(source), (hashes) => Record.keys(hashes))
      )

      yield* comfy(["codegen", "--out", file("nodes.ts"), "--from-workflows", file("txt2img.json")])
      const used = EditorWorkflow.classTypes(yield* EditorWorkflow.decode(Samples.txt2imgEditor))
      // The editor-only Note is not asked for.
      assert.deepStrictEqual(Array.sort(yield* classRequests, Order.String), Array.sort(used, Order.String))
      assert.deepStrictEqual(yield* written, Option.some(Array.sort(used, Order.String)))

      const before = (yield* classRequests).length
      const workflows = ["--from-workflows", file("fox.png"), "--from-workflows", file("upscale.json")]
      yield* comfy(["codegen", "--out", file("nodes.ts"), ...workflows, "--classes", "KSampler"])
      assert.deepStrictEqual(Array.sort(Array.drop(yield* classRequests, before), Order.String), [
        "ImageScaleBy",
        "KSampler",
        "LoadImage",
        "SaveImage"
      ])
      assert.deepStrictEqual(yield* written, Option.some(["ImageScaleBy", "KSampler", "LoadImage", "SaveImage"]))

      // --module keeps those of its modules.
      yield* comfy(["codegen", "--out", file("nodes.ts"), ...workflows, "--module", "comfy_extras"])
      assert.deepStrictEqual(yield* written, Option.some(["ImageScaleBy"]))
    }).pipe(Effect.scoped)
  )

  it.effect("codegen names every class the server or the saved node list lacks, and writes nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({ "object_info.json": yield* toJson(Samples.objectInfo) })
      const missing = ["--classes", "KSampler,KSamplr,MadeUp"]
      const hints = [
        "leave them out of --classes and --from-workflows, or generate from a server that has them",
        "if one is installed, ComfyUI's log says why it does not work"
      ]

      const fromServer = yield* Effect.flip(comfy(["codegen", "--out", file("nodes.ts"), ...missing]))
      assert.instanceOf(fromServer, RpcCli.ProcedureFailed)
      assert.strictEqual(fromServer.tag, "codegen")
      // Asked for one class at a time, the server names no others, so the
      // nearest is one asked for.
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 3), [
        "the node classes have no KSamplr (did you mean KSampler?) or MadeUp",
        ...hints
      ])
      assert.isFalse(yield* fs.exists(file("nodes.ts")))

      const saved = ["--object-info", file("object_info.json")]
      const fromFile = yield* Effect.flip(
        offline(["codegen", "--out", file("nodes.ts"), ...saved, "--classes", "Load Image"])
      )
      assert.instanceOf(fromFile, RpcCli.ProcedureFailed)
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 3), [
        "the node classes have no Load Image (did you mean LoadImage?)",
        ...hints
      ])
      assert.isFalse(yield* fs.exists(file("nodes.ts")))

      yield* offline(["codegen", "--out", file("nodes.ts"), ...saved, "--classes", "LoadImage"])
      assert.include(yield* fs.readFileString(file("nodes.ts")), 'export const LoadImage = Graph.node("LoadImage", {')
      assert.notInclude(yield* fs.readFileString(file("nodes.ts")), "comfyui:")
    }).pipe(Effect.scoped)
  )

  it.effect("codegen and convert read a node list saved with get-object-info, and call no server", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* comfy(["get-object-info"])
      const saved = Array.last(yield* stdoutLines).pipe(Option.getOrElse(() => ""))
      const { file } = yield* writeFiles({
        "object_info.json": saved,
        "txt2img.json": yield* toJson(Samples.txt2imgEditor)
      })
      yield* comfy(["codegen", "--out", file("live.ts")])
      yield* comfy(["convert", file("txt2img.json")])
      const live = Array.last(yield* stdoutLines).pipe(Option.getOrElse(() => ""))

      // Without the saved list, the same command needs the server.
      yield* Effect.flip(offline(["codegen", "--out", file("saved.ts")]))
      yield* offline(["codegen", "--out", file("saved.ts"), "--object-info", file("object_info.json")])
      yield* offline(["codegen", "--out", file("live.ts"), "--check", "--object-info", file("object_info.json")])
      yield* offline(["convert", file("txt2img.json"), "--object-info", file("object_info.json")])
      yield* offline([
        "convert",
        file("txt2img.json"),
        "--object-info",
        file("object_info.json"),
        "--out",
        file("made/for/it/txt2img.api.json")
      ])

      const fromServer = yield* fs.readFileString(file("live.ts"))
      const fromFile = yield* fs.readFileString(file("saved.ts"))
      assert.deepStrictEqual(NodeCodegen.recordedHashes(fromFile), NodeCodegen.recordedHashes(fromServer))
      assert.include(fromFile, 'export const KSampler = Graph.node("KSampler", {')
      assert.notInclude(fromFile, "comfyui:")
      assert.include(
        yield* stderrLines,
        `${file("live.ts")} matches the ${Record.size(Option.getOrElse(NodeCodegen.recordedHashes(fromServer), () => ({})))} node classes in the saved node list`
      )
      const converted = Array.last(yield* stdoutLines).pipe(Option.getOrElse(() => ""))
      assert.strictEqual(converted, live)
      assert.strictEqual(yield* fs.readFileString(file("made/for/it/txt2img.api.json")), live)
      const api = yield* Schema.decodeEffect(ApiJson)(live)
      assert.strictEqual(api["6"]?.inputs["text"], "a cat in a hat")
    }).pipe(Effect.scoped)
  )

  it.effect(
    "models writes the server's model names where git ignores them",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { directory, file } = yield* writeFiles({ "object_info.json": yield* toJson(Samples.objectInfo) })
        yield* git(directory, "init", "--quiet")
        const status = git(directory, "status", "--porcelain", "--untracked-files=all", "src")
        const out = file("src/models.d.ts")

        yield* comfy(["models", "--out", out])
        const source = yield* fs.readFileString(out)
        assert.include(source, '| "sd_xl_base_1.0.safetensors"')
        assert.strictEqual(yield* fs.readFileString(file("src/.gitignore")), "/models.d.ts\n")
        assert.strictEqual(yield* status, "?? src/.gitignore\n")
        const wrote = `wrote the model names of 1 node classes to ${out}`
        assert.deepStrictEqual(yield* stderrLines, [
          `added models.d.ts to ${file("src/.gitignore")}, to keep the names out of git`,
          wrote
        ])

        // Again, from a saved node list: git ignores it by now.
        yield* offline(["models", "--out", out, "--object-info", file("object_info.json")])
        assert.strictEqual(yield* fs.readFileString(out), source)
        assert.strictEqual(yield* fs.readFileString(file("src/.gitignore")), "/models.d.ts\n")
        assert.deepStrictEqual(Array.drop(yield* stderrLines, 2), [wrote])
      }).pipe(Effect.scoped),
    20_000
  )

  it.effect(
    "models keeps the .gitignore that is there, and adds nothing when another ignores the file",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { directory, file } = yield* writeFiles({ ".gitignore": "node_modules\nlocal" })
        const saved = ["--object-info", file("object_info.json")]
        yield* fs.writeFileString(file("object_info.json"), yield* toJson({}))
        // No repository yet: the names are kept out of the one that may come.
        yield* offline(["models", "--out", file("models.d.ts"), ...saved])
        yield* offline(["models", "--out", file("models.d.ts"), ...saved])
        assert.strictEqual(yield* fs.readFileString(file(".gitignore")), "node_modules\nlocal\n/models.d.ts\n")
        assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 1), [
          `wrote ${file("models.d.ts")}, which has no names: the server lists no model files`
        ])

        yield* git(directory, "init", "--quiet")
        yield* offline(["models", "--out", file("local/models.d.ts"), ...saved])
        assert.isTrue(yield* fs.exists(file("local/models.d.ts")))
        assert.isFalse(yield* fs.exists(file("local/.gitignore")))
      }).pipe(Effect.scoped),
    20_000
  )

  it.effect(
    "models refuses to write over a file git tracks, or one a build would compile",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { directory, file } = yield* writeFiles({ "models.d.ts": "export {}\n" })
        yield* git(directory, "init", "--quiet")
        yield* git(directory, "add", "models.d.ts")
        const failed = yield* Effect.flip(comfy(["models", "--out", file("models.d.ts")]))
        assert.instanceOf(failed, RpcCli.ProcedureFailed)
        assert.include(Array.join(yield* stderrLines, "\n"), `git tracks ${file("models.d.ts")}`)
        assert.strictEqual(yield* fs.readFileString(file("models.d.ts")), "export {}\n")
        assert.isFalse(yield* fs.exists(file(".gitignore")))

        assert.instanceOf(yield* Effect.flip(comfy(["models", "--out", file("models.ts")])), CliError.ShowHelp)
        assert.isFalse(yield* fs.exists(file("models.ts")))
      }).pipe(Effect.scoped),
    20_000
  )

  it.effect("codegen and convert name a class whose definition fails, as one the server lacks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2imgEditor) })
      const saved = file("txt2img.json")

      yield* Effect.flip(withBrokenKSampler(["codegen", "--out", file("nodes.ts"), "--from-workflows", saved]))
      assert.include(yield* stderrLines, "the node classes have no KSampler")
      assert.isFalse(yield* fs.exists(file("nodes.ts")))

      yield* Effect.flip(withBrokenKSampler(["convert", saved]))
      const { problems } = yield* parseConversionFailed(Array.last(yield* stderrLines).pipe(Option.getOrElse(() => "")))
      assert.deepStrictEqual(problems, [{ _tag: "UnknownNodeClass", nodeId: "3", classType: "KSampler" }])
    }).pipe(Effect.scoped)
  )

  it.effect("convert prints every class the saved node list lacks, and passes the API format through", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({
        "object_info.json": yield* toJson(Samples.objectInfo),
        "made-up.json": yield* toJson({ version: 0.4, nodes: [{ id: 1, type: "MadeUp", mode: 0 }], links: [] }),
        "api.json": yield* toJson(Samples.txt2img)
      })
      const error = yield* Effect.flip(
        offline(["convert", file("made-up.json"), "--object-info", file("object_info.json")])
      )
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const printed = yield* parseConversionFailed(Array.join(yield* stderrLines, "\n"))
      assert.match(EditorWorkflow.describeProblem(printed.problems[0]), /MadeUp/)

      yield* offline(["convert", file("api.json"), "--object-info", file("object_info.json")])
      const passed = Array.last(yield* stdoutLines).pipe(Option.getOrElse(() => ""))
      assert.deepStrictEqual(yield* Schema.decodeEffect(ApiJson)(passed), Samples.txt2img)
    }).pipe(Effect.scoped)
  )

  it.effect("to-ts writes a workflow file in either format, or a PNG, as Graph code, printed or to --out", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const specs = NodeSpec.fromObjectInfo(yield* decodeObjectInfo(Samples.objectInfo))
      const api = yield* decodeApi(Samples.txt2img)
      const fromApi = yield* GraphCodegen.generate(api, specs)
      const converted = yield* EditorWorkflow.toApi(yield* EditorWorkflow.decode(Samples.txt2imgEditor), specs)
      const fromEditor = yield* GraphCodegen.generate(converted, specs)
      const { file } = yield* writeFiles({
        "object_info.json": yield* toJson(Samples.objectInfo),
        "api.json": yield* toJson(Samples.txt2img),
        "editor.json": yield* toJson(Samples.txt2imgEditor),
        "fox.png": Samples.png(Samples.pngText("prompt", yield* toJson(Samples.txt2img)))
      })
      const saved = ["--object-info", file("object_info.json")]
      const printed = Effect.map(stdoutLines, (lines) => `${Array.last(lines).pipe(Option.getOrElse(() => ""))}\n`)

      yield* offline(["to-ts", file("api.json"), ...saved])
      assert.strictEqual(yield* printed, fromApi.source)
      assert.include(fromApi.source, 'import * as Nodes from "./nodes.ts"')
      assert.include(fromApi.source, "Nodes.KSampler({")
      yield* offline(["to-ts", file("fox.png"), ...saved])
      assert.strictEqual(yield* printed, fromApi.source)
      yield* offline(["to-ts", file("editor.json"), ...saved])
      assert.strictEqual(yield* printed, fromEditor.source)

      yield* offline(["to-ts", file("api.json"), ...saved, "--out", file("generated/txt2img.ts")])
      assert.strictEqual(yield* fs.readFileString(file("generated/txt2img.ts")), fromApi.source)
      assert.strictEqual(
        Array.last(yield* stderrLines).pipe(Option.getOrUndefined),
        `wrote ${Record.size(api)} nodes to ${file("generated/txt2img.ts")}`
      )

      const options = ["--nodes", "../nodes.ts", "--import", "@me/graph", "--omit-defaults"]
      yield* offline(["to-ts", file("api.json"), ...saved, ...options])
      const shorter = yield* GraphCodegen.generate(api, specs, {
        nodesFrom: "../nodes.ts",
        importFrom: "@me/graph",
        omitDefaults: true
      })
      assert.strictEqual(yield* printed, shorter.source)
      assert.include(shorter.source, 'import { Graph } from "@me/graph"')
    }).pipe(Effect.scoped)
  )

  it.effect("to-ts asks the server for just the classes the workflow uses, without --object-info", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "api.json": yield* toJson(Samples.txt2img) })
      yield* comfy(["to-ts", file("api.json")])
      const source = Array.last(yield* stdoutLines).pipe(Option.getOrElse(() => ""))
      assert.include(source, "Nodes.CheckpointLoaderSimple({")
      const { classRequests } = yield* FakeComfy.Fake
      const used = Array.map(Record.values(yield* decodeApi(Samples.txt2img)), (node) => node.class_type)
      assert.deepStrictEqual(
        Array.sort(yield* classRequests, Order.String),
        Array.sort(Array.dedupe(used), Order.String)
      )
    }).pipe(Effect.scoped)
  )

  it.effect("to-ts says which nodes it cannot check, and prints every problem of a workflow it cannot write", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({
        "object_info.json": yield* toJson(Samples.objectInfo),
        "made-up.json": yield* toJson({ "1": { class_type: "MadeUp", inputs: { strength: 2 } } }),
        "loop.json": yield* toJson({
          "1": { class_type: "MadeUp", inputs: { image: ["2", 0] } },
          "2": { class_type: "MadeUp", inputs: { image: ["1", 0] } },
          "3": { class_type: "MadeUp", inputs: { image: ["9", 0] } }
        }),
        "not-a-workflow.json": yield* toJson({ "1": 5 }),
        "made-up-editor.json": yield* toJson({ version: 0.4, nodes: [{ id: 1, type: "MadeUp", mode: 0 }], links: [] })
      })
      const saved = ["--object-info", file("object_info.json")]

      yield* offline(["to-ts", file("made-up.json"), ...saved])
      assert.include(Array.last(yield* stdoutLines).pipe(Option.getOrElse(() => "")), 'Graph.unchecked("MadeUp", {')
      assert.deepStrictEqual(Array.takeRight(yield* stderrLines, 1), [
        'node 1 (MadeUp) is written with Graph.unchecked: "MadeUp" is not in the node list'
      ])

      const failed = yield* Effect.flip(offline(["to-ts", file("loop.json"), ...saved]))
      assert.instanceOf(failed, RpcCli.ProcedureFailed)
      assert.strictEqual(failed.tag, "to-ts")
      const invalid = yield* parseInvalidWorkflow(Array.last(yield* stderrLines).pipe(Option.getOrElse(() => "")))
      assert.deepStrictEqual(
        Array.map(invalid.problems, (problem) => GraphCodegen.describeProblem(problem)),
        [
          "Node 3's image links to node 9, which the workflow does not have. Link it to a node it has.",
          "Nodes 1, 2 read from each other in a loop, which ComfyUI cannot run. Break the loop."
        ]
      )

      const unusable = yield* Effect.flip(offline(["to-ts", file("not-a-workflow.json"), ...saved]))
      assert.instanceOf(unusable, Unusable)
      assert.strictEqual(unusable.given, file("not-a-workflow.json"))
      assert.instanceOf(
        yield* Effect.flip(offline(["to-ts", file("made-up-editor.json"), ...saved])),
        RpcCli.ProcedureFailed
      )
      const conversion = yield* parseConversionFailed(Array.last(yield* stderrLines).pipe(Option.getOrElse(() => "")))
      assert.match(EditorWorkflow.describeProblem(conversion.problems[0]), /MadeUp/)
    }).pipe(Effect.scoped)
  )

  it.effect("run sets values in a workflow whose image the server lacks, given one to upload", () =>
    Effect.gen(function* () {
      // Saved on another server, which had bird.png.
      const elsewhere = Record.set(Samples.upscale, "1", {
        class_type: "LoadImage",
        inputs: { image: "bird.png" },
        _meta: { title: "Photo" }
      })
      const { file } = yield* writeFiles({ "upscale.json": yield* toJson(elsewhere), "bird.png": FakeComfy.imageBytes })
      const upload = ["--upload", `Photo.image=${file("bird.png")}`]
      yield* comfy(["run", file("upscale.json"), ...upload, "--params"])
      const description = yield* parseDescription(Array.join(yield* stdoutLines, "\n"))
      assert.include(
        Array.map(description.parameters, (parameter) => parameter.address),
        "1.image"
      )
      yield* comfy(["run", file("upscale.json"), ...upload, "--set", "Upscale.scale_by=3"])
      assert.strictEqual((yield* queuedInputs("2"))["scale_by"], 3)
      assert.strictEqual((yield* queuedInputs("1"))["image"], "bird.png")
    }).pipe(Effect.scoped)
  )

  it.effect("run --only lists and sets inputs beside an output the server lacks an image for", () =>
    Effect.gen(function* () {
      const elsewhere = {
        ...Samples.upscale,
        "8": { class_type: "LoadImage", inputs: { image: "bird.png" } },
        "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "bird" } }
      }
      const { file } = yield* writeFiles({ "upscale.json": yield* toJson(elsewhere) })
      const refused = yield* Effect.flip(comfy(["run", file("upscale.json"), "--params"]))
      assert.instanceOf(refused, RpcCli.ProcedureFailed)
      yield* comfy(["run", file("upscale.json"), "--only", "Big", "--params"])
      const description = yield* parseDescription(Array.join(yield* stdoutLines, "\n"))
      assert.include(
        Array.map(description.parameters, (parameter) => parameter.address),
        "2.scale_by"
      )
      yield* comfy(["run", file("upscale.json"), "--only", "Big", "--set", "Upscale.scale_by=3"])
      assert.strictEqual((yield* queuedInputs("2"))["scale_by"], 3)
    }).pipe(Effect.scoped)
  )

  it.effect("run reads the workflow in a PNG and the settings beside it", () =>
    Effect.gen(function* () {
      const settings: Template.Settings = { params: { prompt: { input: "Positive.text" } } }
      const { file } = yield* writeFiles({
        "fox.png": Samples.png(Samples.pngText("prompt", yield* toJson(Samples.txt2img))),
        "fox.template.json": yield* toJson(settings)
      })
      yield* comfy(["run", file("fox.png"), "--set", "prompt=a fox"])
      assert.strictEqual((yield* queuedInputs("6"))["text"], "a fox")
    }).pipe(Effect.scoped)
  )

  it.effect("run prints every problem with the values to stderr and queues nothing", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2img) })
      const error = yield* comfy(["run", file("txt2img.json"), "--set", "3.steps=0", "--set", "Nowhere.x=1"]).pipe(
        Effect.flip
      )
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const printed = yield* parseTemplateInvalid(Array.join(yield* stderrLines, "\n"))
      assert.deepStrictEqual(printed.problems, [
        {
          _tag: "BadValue",
          name: "3.steps",
          address: "3.steps",
          message: "Expected a value greater than or equal to 1"
        },
        { _tag: "UnknownName", name: "Nowhere.x", closest: [] }
      ])
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/prompt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("run keeps the workflow in the files, unless told not to", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2imgEditor) })
      const sent = Effect.fnUntraced(function* (...flags: ReadonlyArray<string>) {
        yield* comfy(["run", file("txt2img.json"), ...flags])
        const last = Array.last(yield* (yield* FakeComfy.Fake).posted("/prompt"))
        const posted = yield* Effect.orDie(Schema.decodeUnknownEffect(PostedExtra)(Option.getOrUndefined(last)))
        return posted.extra_data.extra_pnginfo
      })
      assert.deepStrictEqual(yield* sent(), { workflow: Samples.txt2imgEditor })
      assert.deepStrictEqual(yield* sent("--no-embed"), {})
    }).pipe(Effect.scoped)
  )

  it.effect("run says a number is read from decimal text only", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "txt2img.json": yield* toJson(Samples.txt2img) })
      const error = yield* comfy(["run", file("txt2img.json"), "--set", "3.steps=0x10", "--set", "3.cfg=1e999"]).pipe(
        Effect.flip
      )
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const printed = yield* parseTemplateInvalid(Array.join(yield* stderrLines, "\n"))
      assert.deepStrictEqual(printed.problems, [
        { _tag: "BadValue", name: "3.steps", address: "3.steps", message: 'Expected a decimal number, got "0x10"' },
        { _tag: "BadValue", name: "3.cfg", address: "3.cfg", message: 'Expected a finite number, got "1e999"' }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("mcp serves each workflow file given as a tool taking its inputs", () =>
    Effect.gen(function* () {
      const settings: Template.Settings = {
        description: "Draws a picture",
        params: { prompt: { input: "Positive.text", description: "What to draw" }, steps: { input: "3.steps" } }
      }
      const { file } = yield* writeFiles({
        "draw.json": yield* toJson(Samples.txt2img),
        "draw.template.json": yield* toJson(settings)
      })
      const listed = yield* mcpAnswer(["mcp", file("draw.json")], { jsonrpc: "2.0", id: 2, method: "tools/list" })
      assert.deepStrictEqual(
        Option.map(decodeToolsListed(listed), (message) => Array.map(message.result.tools, (each) => each.name)),
        Option.some([...Cli.tools, "draw"])
      )
      const tool = Option.flatMap(decodeTemplateTool(listed), (message) =>
        Array.findFirst(message.result.tools, (each) => each.name === "draw")
      )
      assert.deepStrictEqual(
        Option.map(tool, (each) => [each.description, Record.keys(each.inputSchema.properties ?? {})]),
        Option.some(["Draws a picture", ["prompt", "steps"]])
      )
      // The server's ranges reach the agent; both inputs have values, so neither is required.
      assert.deepStrictEqual(
        Option.map(tool, (each) => each.inputSchema.properties?.["steps"]),
        Option.some({ anyOf: [{ type: "integer", minimum: 1, maximum: 10000 }, { type: "null" }] })
      )

      const called = yield* mcpAnswer(["mcp", file("draw.json")], {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "draw", arguments: { prompt: "a fox", steps: 12 } }
      })
      yield* Effect.orDie(decodeToolCalled(called))
      assert.strictEqual((yield* queuedInputs("6"))["text"], "a fox")
      assert.strictEqual((yield* queuedInputs("3"))["steps"], 12)
      // Seeds the call leaves out are drawn anew.
      assert.notStrictEqual((yield* queuedInputs("3"))["seed"], 156680208700286)
    }).pipe(Effect.scoped)
  )

  it.effect("mcp --no-embed keeps the workflow out of the files of every tool that runs one", () =>
    Effect.gen(function* () {
      const { file } = yield* writeFiles({ "draw.json": yield* toJson(Samples.txt2imgEditor) })
      const sent = Effect.fnUntraced(function* (flags: ReadonlyArray<string>, name: string, args: unknown) {
        const called = yield* mcpAnswer(["mcp", ...flags, file("draw.json")], {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name, arguments: args }
        })
        yield* Effect.orDie(decodeToolCalled(called))
        const last = Array.last(yield* (yield* FakeComfy.Fake).posted("/prompt"))
        const posted = yield* Effect.orDie(Schema.decodeUnknownEffect(PostedExtra)(Option.getOrUndefined(last)))
        return posted.extra_data.extra_pnginfo
      })
      const source = { _tag: "Inline", workflow: Samples.txt2imgEditor }
      assert.deepStrictEqual(yield* sent([], "RunTemplate", { source }), { workflow: Samples.txt2imgEditor })
      assert.deepStrictEqual(yield* sent(["--no-embed"], "RunTemplate", { source }), {})
      assert.deepStrictEqual(yield* sent(["--no-embed"], "draw", {}), {})
      // What a call asks for itself still goes.
      const own = { extra_pnginfo: { by: "me" } }
      assert.deepStrictEqual(yield* sent(["--no-embed"], "RunTemplate", { source, extraData: own }), { by: "me" })
    }).pipe(Effect.scoped)
  )

  it.effect("mcp --readonly serves only the read-only tools and refuses non-readonly calls", () =>
    Effect.gen(function* () {
      const listed = yield* mcpAnswer(["mcp", "--readonly"], { jsonrpc: "2.0", id: 2, method: "tools/list" })
      const tools = Option.map(decodeToolsListed(listed), (message) => message.result.tools)
      assert.deepStrictEqual(
        Option.map(tools, (all) => Array.map(all, (tool) => tool.name)),
        Option.some([
          "GetSystemStats",
          "GetFeatures",
          "GetObjectInfo",
          "SearchNodes",
          "SuggestNodes",
          "GetNodeReplacements",
          "ListModelFolders",
          "ListModels",
          "GetModelMetadata",
          "ListEmbeddings",
          "GetQueue",
          "GetHistory",
          "ListJobs",
          "GetJob",
          "GetImage",
          "WatchPrompt",
          "DescribeTemplate",
          "ListWorkflows",
          "GetWorkflow",
          "ListTemplates",
          "SearchTemplates",
          "ListAssets",
          "GetAsset",
          "GetAssetContent",
          "HasAssetHash",
          "ListAssetTags",
          "RefineAssetTags"
        ])
      )
      assert.isTrue(Option.exists(tools, (all) => Array.every(all, (tool) => tool.annotations?.readOnlyHint === true)))
      for (const params of [
        { name: "Run", arguments: { workflow: Samples.txt2img } },
        { name: "ClearQueue", arguments: {} }
      ]) {
        const answer = yield* mcpAnswer(["mcp", "--readonly"], { jsonrpc: "2.0", id: 2, method: "tools/call", params })
        assert.isTrue(Option.isSome(decodeRpcError(answer)))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("upload-image and get-image transfer binary files to and from ComfyUI", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, file } = yield* writeFiles({ "photo.png": FakeComfy.imageBytes })
      yield* comfy(["upload-image", file("photo.png"), "--subfolder", "shots"])
      const [uploadedLine] = yield* stdoutLines
      const uploaded = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.toCodecJson(ComfySchema.ImageRef))
      )(uploadedLine)
      assert.strictEqual(uploaded.filename, "photo.png")
      assert.strictEqual(uploaded.subfolder, "shots")
      assert.strictEqual(uploaded.type, "input")

      const dest = `${directory}/out/downloaded.png`
      yield* comfy([
        "get-image",
        uploaded.filename,
        "--subfolder",
        uploaded.subfolder,
        "--type",
        "input",
        "--out",
        dest
      ])
      assert.isTrue(Bytes.Equivalence(yield* fs.readFile(dest), FakeComfy.imageBytes))

      // ComfyUI writes the alpha anew, as a PNG: black, with the image's alpha.
      const alphaDest = `${directory}/out/alpha.png`
      yield* comfy([
        "get-image",
        uploaded.filename,
        "--subfolder",
        uploaded.subfolder,
        "--type",
        "input",
        "--channel",
        "a",
        "--out",
        alphaDest
      ])
      const alpha = yield* (yield* ComfyClient.ComfyClient)("GetImage", { ...uploaded, channel: "a" })
      assert.isFalse(Bytes.Equivalence(alpha, FakeComfy.imageBytes))
      assert.isTrue(Bytes.Equivalence(yield* fs.readFile(alphaDest), alpha))

      const maskFile = (yield* writeFiles({ "photo-mask.png": FakeComfy.imageBytes })).file("photo-mask.png")
      yield* comfy([
        "upload-mask",
        maskFile,
        "--original-filename",
        uploaded.filename,
        "--original-subfolder",
        uploaded.subfolder,
        "--original-type",
        "input",
        "--subfolder",
        "shots"
      ])
      const lines = yield* stdoutLines
      const maskRef = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.toCodecJson(ComfySchema.ImageRef))
      )(lines.at(-1))
      assert.strictEqual(maskRef.filename, "photo-mask.png")
      assert.strictEqual(maskRef.subfolder, "shots")
    }).pipe(Effect.scoped)
  )

  it.effect("get-image leaves --out as it was when ComfyUI has no such file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* writeFiles({ "kept.png": FakeComfy.imageBytes })
      const error = yield* comfy(["get-image", "missing.png", "--out", file("kept.png")]).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.include((yield* stderrLines).at(-1) ?? "", "404")
      assert.isTrue(Bytes.Equivalence(yield* fs.readFile(file("kept.png")), FakeComfy.imageBytes))
    }).pipe(Effect.scoped)
  )

  it.effect("get-image leaves what is at --out when it cannot be opened", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, file } = yield* writeFiles({ "photo.png": FakeComfy.imageBytes, "kept.png": "kept" })
      yield* comfy(["upload-image", file("photo.png")])
      yield* fs.chmod(file("kept.png"), 0o444)
      yield* fs.makeDirectory(`${directory}/folder`)
      const download = (out: string) => comfy(["get-image", "photo.png", "--type", "input", "--out", out])
      yield* Effect.flip(download(file("kept.png")))
      assert.strictEqual(yield* fs.readFileString(file("kept.png")), "kept")
      yield* Effect.flip(download(file("folder")))
      assert.isTrue(yield* fs.exists(file("folder")))
    }).pipe(Effect.scoped)
  )

  it.effect("runs search-nodes, suggest-nodes, list-jobs and get-job derived subcommands", () =>
    Effect.gen(function* () {
      const { file } = yield* workflowFile("KSampler")
      yield* comfy(["run", file])
      const runLines = yield* stdoutLines
      const firstEvent = yield* parseEvent(runLines[0])
      const promptId = firstEvent.promptId

      yield* comfy(["search-nodes", "--query", "sampler"])
      const searchLine = (yield* stdoutLines).at(-1) ?? ""
      assert.include(searchLine, "KSampler")

      yield* comfy(["suggest-nodes", "--node-class", "KSampler", "--output", "LATENT"])
      const suggestLine = (yield* stdoutLines).at(-1) ?? ""
      assert.include(suggestLine, "VAEDecode")

      yield* comfy(["list-jobs", "--limit", "10"])
      const jobsLine = (yield* stdoutLines).at(-1) ?? ""
      assert.include(jobsLine, promptId)

      yield* comfy(["get-job", "--prompt-id", promptId])
      const jobLine = (yield* stdoutLines).at(-1) ?? ""
      assert.include(jobLine, '"status": "completed"')
    }).pipe(Effect.scoped)
  )
})

// Runs `comfy get-system-stats` as the binary does, with this configuration.
const statsThrough = (config: Record<string, string>) =>
  Effect.gen(function* () {
    yield* configured(["get-system-stats"]).pipe(withConfig(config))
    const [line] = yield* stdoutLines
    return line ?? ""
  })

// `Client.layerClient` and `Client.layerConnection` call ComfyUI with `fetch`.
layer(Layer.mergeAll(Fake, FetchHttpClient.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto), {
  buildPerTest: true
})("Client.layerClient and Client.layerConnection", (it) => {
  it.effect("mcp --readonly refuses workflow templates without reading files or connecting", () =>
    Effect.gen(function* () {
      const error = yield* configured(["mcp", "--readonly", "draw.json"]).pipe(
        withConfig({ COMFY_HOST_URL: "not a url" }),
        Effect.flip
      )
      assert.instanceOf(error, ReadonlyTemplates)
      assert.strictEqual(error[Runtime.errorReported], false)
      assert.isTrue(Array.some(yield* stderrLines, (line) => String.includes(line, readonlyTemplates)))
    }).pipe(Effect.scoped)
  )
  it.effect("calls ComfyUI at COMFYUI_URL", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      assert.include(yield* statsThrough({ COMFYUI_URL: baseUrl.href }), "RTX 4090")
    })
  )

  it.effect("calls the ComfyUI that COMFY_LOCAL tells of, which up finds running", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const { file } = yield* writeFiles({
        "comfy.json": yield* toJson({ docker: { image: "not-started" }, port: Number(baseUrl.port) })
      })
      const config = { COMFY_LOCAL: file("comfy.json") }
      assert.include(yield* statsThrough(config), "RTX 4090")
      yield* configured(["up"]).pipe(withConfig(config))
      assert.strictEqual((yield* stdoutLines).at(-1), `ComfyUI already runs at http://127.0.0.1:${baseUrl.port}`)
    }).pipe(Effect.scoped)
  )

  it.effect("up and down say what to set when COMFY_LOCAL is unset", () =>
    Effect.gen(function* () {
      for (const command of ["up", "down"]) {
        const error = yield* Effect.flip(configured([command]).pipe(withConfig({})))
        assert.instanceOf(error, MissingLocalFile)
      }
      assert.isTrue(Array.some(yield* stderrLines, (line) => String.includes(line, "Set COMFY_LOCAL to a file")))
    })
  )

  it.effect("calls the host at COMFY_HOST_URL with COMFY_HOST_TOKEN", () =>
    Effect.gen(function* () {
      const url = yield* FakeComfy.hostUrl
      assert.include(yield* statsThrough({ COMFY_HOST_URL: url, COMFY_HOST_TOKEN: "s3cret" }), "RTX 4090")
    })
  )

  it.effect("reads the configuration only for a command that calls ComfyUI", () =>
    Effect.gen(function* () {
      const broken = withConfig({ COMFYUI_URL: "gpu.lan:8188", COMFY_HOST_URL: "not a url" })
      const { file } = yield* writeFiles({
        "object_info.json": yield* toJson(Samples.objectInfo),
        "txt2img.json": yield* toJson(Samples.txt2imgEditor)
      })
      const savedList = ["--object-info", file("object_info.json")]
      yield* configured(["--help"]).pipe(broken)
      yield* configured(["--version"]).pipe(broken)
      yield* configured(["convert", file("txt2img.json"), ...savedList]).pipe(broken)
      yield* configured(["codegen", "--out", file("nodes.ts"), ...savedList]).pipe(broken)
      // A command refused for want of --yes says so, rather than what is wrong with the configuration.
      for (const args of [
        ["delete-workflow", "--path", "a.json"],
        ["remove-asset-tags", "00000000-0000-4000-8000-000000000000", "pet"]
      ]) {
        const unconfirmed = yield* Effect.flip(configured(args).pipe(broken))
        assert.instanceOf(unconfirmed, RpcCli.ConfirmationRequired)
      }

      for (const args of [
        ["get-system-stats"],
        ["convert", file("txt2img.json")],
        ["codegen", "--out", file("nodes.ts")]
      ]) {
        const failed = yield* Effect.flip(configured(args).pipe(broken))
        assert.instanceOf(failed, Config.ConfigError)
        assert.include(failed.message, "COMFY_HOST_URL")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("serve reads no COMFY_HOST_URL, which only the client calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const config = withConfig({ COMFYUI_URL: baseUrl.href, COMFY_HOST_TOKEN: "chosen", COMFY_HOST_URL: "not a url" })
      yield* Effect.forkScoped(configured(["serve"]).pipe(config))
      const line = yield* awaitStderr(/^comfy serve: RPC at/)
      const url = String.replace(line, "comfy serve: RPC at ", "")
      const remote = yield* Layer.build(ComfyClient.layerRemote({ url, token: Redacted.make("chosen") }))
      const stats = yield* Context.get(remote, ComfyClient.ComfyClient)("GetSystemStats")
      assert.strictEqual(stats.system.comfyui_version, FakeComfy.systemStats.system.comfyui_version)
    }).pipe(Effect.scoped)
  )
})

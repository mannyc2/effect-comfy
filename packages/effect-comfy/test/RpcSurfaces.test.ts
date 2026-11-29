import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Predicate,
  Queue,
  Redacted,
  Ref,
  Runtime,
  Schema,
  Stream,
  String
} from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { Command } from "effect/cli"
import { SecureRandom } from "effect/crypto"
import { HttpBody, HttpClient, HttpClientError, HttpClientResponse } from "effect/http"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { TestConsole } from "effect/testing"
import { ComfyClient, ComfyHandlers, ComfyRpcs, RpcCli, RpcGuards, RpcMcp } from "../src/index.ts"

// A fake ComfyUI. It answers the endpoints the handlers use, records every
// /prompt body it was sent, and keeps the ids it queued. A workflow with a
// `DropsReply` node is queued but its connection fails before the answer; one
// with a `DropsRequest` node fails in transit the first time, before it is
// queued.
class Fake extends Context.Service<
  Fake,
  { readonly sent: Ref.Ref<ReadonlyArray<string>>; readonly queued: Ref.Ref<ReadonlyArray<string>> }
>()("test/Fake") {}

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
const PromptBody = Schema.fromJsonString(Schema.Struct({ prompt_id: Schema.String }))

const systemStats = {
  system: { os: "posix", python_version: "3.12.9", comfyui_version: "0.3.40", ram_total: 1 },
  devices: [{ name: "cuda:0 RTX 4090", type: "cuda", index: 0, vram_total: 24, vram_free: 20 }]
}

const FakeComfy = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const { sent, queued } = yield* Fake
    return HttpClient.make((request) =>
      Effect.gen(function* () {
        const url = new URL(request.url)
        const respond = (status: number, body: unknown) =>
          HttpClientResponse.fromWeb(request, Response.json(body, { status }))
        const transportError = new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "connection reset" })
        })
        if (url.pathname === "/system_stats") {
          return respond(200, systemStats)
        }
        if (url.pathname === "/queue") {
          const ids = yield* Ref.get(queued)
          return respond(200, { queue_running: [], queue_pending: Array.map(ids, (id) => [7, id, {}, {}, []]) })
        }
        if (String.startsWith("/history/")(url.pathname)) {
          return respond(200, {})
        }
        const body = request.body
        if (url.pathname === "/prompt" && body instanceof HttpBody.Uint8Array) {
          const text = new TextDecoder().decode(body.body)
          const before = yield* Ref.getAndUpdate(sent, (all) => [...all, text])
          const { prompt_id } = yield* Schema.decodeEffect(PromptBody)(text).pipe(Effect.orDie)
          if (String.includes("BadNode")(text)) {
            return respond(400, {
              error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation" },
              node_errors: { "9": { errors: [{ message: "Required input is missing" }] } }
            })
          }
          if (String.includes("DropsRequest")(text) && !before.includes(text)) {
            return yield* transportError
          }
          yield* Ref.update(queued, (ids) => [...ids, prompt_id])
          if (String.includes("DropsReply")(text)) {
            return yield* transportError
          }
          return respond(200, { prompt_id, number: 7, node_errors: {} })
        }
        return respond(404, {})
      })
    )
  })
).pipe(
  Layer.provideMerge(
    Layer.effect(
      Fake,
      Effect.all({ sent: Ref.make<ReadonlyArray<string>>([]), queued: Ref.make<ReadonlyArray<string>>([]) })
    )
  )
)

// Zero bytes make the generated prompt id predictable.
const ZeroRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size))
)
const generatedId = "00000000-0000-4000-8000-000000000000"

const Handlers = ComfyHandlers.layer.pipe(
  Layer.provideMerge(FakeComfy),
  Layer.provide([ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") }), ZeroRandom])
)

const token = Redacted.make("s3cret")
const authorization = { authorization: "Bearer s3cret" }
const Env = Layer.mergeAll(Handlers, RpcGuards.layerBearerToken(token), NodeServices.layer, TestConsole.layer)

const client = RpcTest.makeClient(ComfyRpcs.ComfyRpcs, { flatten: true })

// The same procedures and handlers behind the bearer token check.
const Guarded = ComfyRpcs.ComfyRpcs.middleware(RpcGuards.BearerToken)
const guardedClient = RpcTest.makeClient(Guarded, { flatten: true })

const sentBodies = Effect.gen(function* () {
  const { sent } = yield* Fake
  return yield* Effect.forEach(yield* Ref.get(sent), (body) => parseJson(body))
})

const runCli = (args: ReadonlyArray<string>, expose: ReadonlyArray<"GetSystemStats" | "QueuePrompt">) =>
  Effect.gen(function* () {
    const cli = RpcCli.make(ComfyRpcs.ComfyRpcs, { name: "comfy", client: yield* client, expose })
    yield* Command.runWith(cli, { version: "0.0.0" })(args)
  }).pipe(Effect.scoped)

const both = ["GetSystemStats", "QueuePrompt"] as const

const workflow = { "3": { class_type: "KSampler", inputs: { seed: 1 } } }
const workflowJson = '{"3":{"class_type":"KSampler","inputs":{"seed":1}}}'
const badWorkflow = { "9": { class_type: "BadNode" } }
const promptId = "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b"

layer(Env, { buildPerTest: true })("ComfyRpcs", (it) => {
  it.effect("calls ComfyUI through the in-process client", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.devices[0]?.name, "cuda:0 RTX 4090")
      const queued = yield* comfy("QueuePrompt", { workflow })
      assert.deepStrictEqual(queued, { promptId: generatedId, number: 7 })
      const rejected = yield* comfy("QueuePrompt", { workflow: badWorkflow }).pipe(Effect.flip)
      assert.instanceOf(rejected, ComfyRpcs.PromptValidationError)
    }).pipe(Effect.scoped)
  )

  it.effect("queues under the caller's prompt id and accepts only lowercase UUIDs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      assert.deepStrictEqual(yield* comfy("QueuePrompt", { workflow, promptId }), { promptId, number: 7 })
      assert.isFalse(Schema.is(ComfyRpcs.PromptId)(String.toUpperCase(promptId)))
      assert.isFalse(Schema.is(ComfyRpcs.PromptId)("abc-123"))
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("QueuePrompt retries", (it) => {
  it.effect("does not post again when ComfyUI queued the prompt before the connection failed", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsReply" } }, promptId })
      assert.deepStrictEqual(queued, { promptId, number: 7 })
      assert.strictEqual((yield* sentBodies).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("posts once more under the same id when the prompt never arrived", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsRequest" } } })
      assert.deepStrictEqual(queued, { promptId: generatedId, number: 7 })
      const bodies = yield* sentBodies
      assert.strictEqual(bodies.length, 2)
      assert.deepStrictEqual(bodies[0], bodies[1])
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("RpcGuards", (it) => {
  it.effect("the in-process client runs the bearer token check", () =>
    Effect.gen(function* () {
      const comfy = yield* guardedClient
      const denied = yield* comfy("GetSystemStats", undefined).pipe(Effect.flip)
      assert.instanceOf(denied, RpcGuards.Unauthorized)
      const wrong = yield* comfy("GetSystemStats", undefined, { headers: { authorization: "Bearer nope" } }).pipe(
        Effect.flip
      )
      assert.instanceOf(wrong, RpcGuards.Unauthorized)
      const stats = yield* comfy("GetSystemStats", undefined, { headers: authorization })
      assert.strictEqual(stats.system.os, "posix")
    }).pipe(Effect.scoped)
  )
})

// A procedure that dies with a message that must not reach the caller.
class BoomRpcs extends RpcGroup.make(Rpc.make("Boom")).middleware(RpcGuards.HideDefects) {}

const BoomHandlers = BoomRpcs.toLayer({
  Boom: () => Effect.die(new Error("could not read /home/tim/secrets.json"))
})

layer(Layer.merge(BoomHandlers, RpcGuards.layerHideDefects))("RpcGuards.HideDefects", (it) => {
  it.effect("sends the caller a defect without its message", () =>
    Effect.gen(function* () {
      const boom = yield* RpcTest.makeClient(BoomRpcs, { flatten: true })
      const exit = yield* boom("Boom", undefined).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.strictEqual(Cause.squash(exit.cause), "Internal error")
      }
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("RpcCli", (it) => {
  it.effect("derives a subcommand and flags from each procedure", () =>
    Effect.gen(function* () {
      yield* runCli(["queue-prompt", "--workflow", workflowJson, "--front", "true"], both)
      const [line] = yield* TestConsole.logLines
      assert.deepStrictEqual(yield* parseJson(line), { promptId: generatedId, number: 7 })
      assert.deepStrictEqual(yield* sentBodies, [{ prompt: workflow, front: true, prompt_id: generatedId }])
    })
  )

  it.effect("takes the payload as --json, with flags overriding its fields", () =>
    Effect.gen(function* () {
      const json = `{"workflow":${workflowJson},"front":false,"promptId":"${promptId}"}`
      yield* runCli(["queue-prompt", "--json", json, "--front", "true"], both)
      assert.deepStrictEqual(yield* sentBodies, [{ prompt: workflow, front: true, prompt_id: promptId }])
    })
  )

  it.effect("prints a declared error to stderr and fails without printing it again", () =>
    Effect.gen(function* () {
      const error = yield* runCli(["queue-prompt", "--workflow", '{"9":{"class_type":"BadNode"}}'], both).pipe(
        Effect.flip
      )
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.strictEqual(error[Runtime.errorReported], false)
      const [line] = yield* TestConsole.errorLines
      assert.isTrue(Predicate.isString(line) && String.includes("PromptValidationError")(line))
    })
  )

  it.effect("only adds subcommands for the exposed procedures", () =>
    Effect.gen(function* () {
      yield* runCli(["--help"], ["GetSystemStats"])
      const help = Array.join(Array.filter(yield* TestConsole.logLines, Predicate.isString), "\n")
      assert.isTrue(String.includes("get-system-stats")(help))
      assert.isFalse(String.includes("queue-prompt")(help))
    })
  )

  it.effect("sends its headers option with every call", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(Guarded, {
        name: "comfy",
        client: yield* guardedClient,
        expose: ["GetSystemStats"],
        headers: Effect.succeed(authorization)
      })
      yield* Command.runWith(cli, { version: "0.0.0" })(["get-system-stats"])
      const [line] = yield* TestConsole.logLines
      assert.isTrue(Predicate.isString(line) && String.includes("cuda:0 RTX 4090")(line))
    }).pipe(Effect.scoped)
  )
})

// A field that would become a flag the CLI already uses.
class HelpRpcs extends RpcGroup.make(Rpc.make("Show", { payload: { help: Schema.String } })) {}

layer(Layer.mergeAll(HelpRpcs.toLayer({ Show: () => Effect.void }), NodeServices.layer, TestConsole.layer))(
  "RpcCli definitions",
  (it) => {
    it.effect("dies with a DefinitionError when a flag is reserved", () =>
      Effect.gen(function* () {
        const cli = RpcCli.make(HelpRpcs, {
          name: "show",
          client: yield* RpcTest.makeClient(HelpRpcs, { flatten: true }),
          expose: ["Show"]
        })
        const exit = yield* Command.runWith(cli, { version: "0.0.0" })(["show"]).pipe(Effect.exit)
        assert.isTrue(Exit.isFailure(exit))
        if (Exit.isFailure(exit)) {
          assert.instanceOf(Cause.squash(exit.cause), RpcCli.DefinitionError)
        }
      }).pipe(Effect.scoped)
    )
  }
)

const guardedTools = (headers: { readonly authorization?: string }) =>
  McpTest.makeClient(
    RpcMcp.layer(Guarded, { client: guardedClient, expose: ["GetSystemStats"], headers: Effect.succeed(headers) }),
    { protocols: [McpProtocol.v2025_11_25] }
  )

layer(Env, { buildPerTest: true })("RpcMcp", (it) => {
  const mcp = McpTest.makeClient(RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: both }), {
    protocols: [McpProtocol.v2025_11_25]
  })

  it.effect("exposes each listed procedure as a tool with its description and hints", () =>
    Effect.gen(function* () {
      const { tools } = yield* (yield* mcp).listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => tool.name),
        ["GetSystemStats", "QueuePrompt"]
      )
      const [stats] = tools
      assert.strictEqual(stats?.description, "Show the ComfyUI server's version, OS and GPU memory.")
      assert.strictEqual(stats?.annotations?.readOnlyHint, true)
    }).pipe(Effect.scoped)
  )

  it.effect("leaves out the procedures that are not listed", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(
        RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: ["GetSystemStats"] }),
        { protocols: [McpProtocol.v2025_11_25] }
      )
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => tool.name),
        ["GetSystemStats"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("calls a tool and maps a declared error to an error result", () =>
    Effect.gen(function* () {
      const session = yield* mcp
      const ok = yield* session.callTool({ name: "QueuePrompt", arguments: { workflow } })
      assert.deepStrictEqual(ok.structuredContent, { promptId: generatedId, number: 7 })
      const failed = yield* session.callTool({ name: "QueuePrompt", arguments: { workflow: badWorkflow } })
      assert.isTrue(failed.isError)
    }).pipe(Effect.scoped)
  )

  it.effect("sends its headers option to the RPC middleware", () =>
    Effect.gen(function* () {
      const denied = yield* (yield* guardedTools({})).callTool({ name: "GetSystemStats", arguments: {} })
      assert.isTrue(denied.isError)
      const allowed = yield* (yield* guardedTools(authorization)).callTool({ name: "GetSystemStats", arguments: {} })
      assert.notStrictEqual(allowed.isError, true)
    }).pipe(Effect.scoped)
  )
})

// Tool names and output shapes MCP requires.
const longTag = String.repeat(65)("x")

class ModelRpcs extends RpcGroup.make(
  Rpc.make("models.list", { success: Schema.Array(Schema.String) }),
  Rpc.make("models_list", { success: Schema.Array(Schema.String) }),
  Rpc.make(longTag)
) {}

const ModelHandlers = ModelRpcs.toLayer({
  "models.list": () => Effect.succeed(["sdxl", "flux"]),
  models_list: () => Effect.succeed([]),
  [longTag]: () => Effect.void
})

const modelClient = RpcTest.makeClient(ModelRpcs, { flatten: true })

const connect = (expose: ReadonlyArray<string>) =>
  McpTest.makeClient(RpcMcp.layer(ModelRpcs, { client: modelClient, expose }), {
    protocols: [McpProtocol.v2025_11_25]
  })

layer(ModelHandlers)("RpcMcp tool rules", (it) => {
  it.effect("cleans the tool name and wraps a success that is not an object as { value }", () =>
    Effect.gen(function* () {
      const session = yield* connect(["models.list"])
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => tool.name),
        ["models_list"]
      )
      const result = yield* session.callTool({ name: "models_list", arguments: {} })
      assert.deepStrictEqual(result.structuredContent, { value: ["sdxl", "flux"] })
    }).pipe(Effect.scoped)
  )

  it.effect("fails with a DefinitionError for clashing, long or unknown names", () =>
    Effect.gen(function* () {
      const clash = yield* connect(["models.list", "models_list"]).pipe(Effect.flip)
      assert.instanceOf(clash, RpcMcp.DefinitionError)
      const long = yield* connect([longTag]).pipe(Effect.flip)
      assert.instanceOf(long, RpcMcp.DefinitionError)
      const unknown = yield* connect(["Nope"]).pipe(Effect.flip)
      assert.instanceOf(unknown, RpcMcp.DefinitionError)
    }).pipe(Effect.scoped)
  )
})

// Streaming procedures go through the same adapters: the CLI prints one line per
// element, MCP sends progress and returns the count and last element.
class CountRpcs extends RpcGroup.make(
  Rpc.make("Count", { payload: { to: Schema.Int }, success: Schema.Int, stream: true })
) {}

const CountHandlers = CountRpcs.toLayer({
  Count: ({ to }) => Stream.range(1, to)
})

const countClient = RpcTest.makeClient(CountRpcs, { flatten: true })

layer(Layer.mergeAll(CountHandlers, NodeServices.layer, TestConsole.layer))("streaming procedures", (it) => {
  it.effect("print one line per element in the CLI", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(CountRpcs, { name: "count", client: yield* countClient, expose: ["Count"] })
      yield* Command.runWith(cli, { version: "0.0.0" })(["count", "--to", "3"])
      assert.deepStrictEqual(yield* TestConsole.logLines, ["1", "2", "3"])
    }).pipe(Effect.scoped)
  )

  it.effect("send MCP progress and return the count and last element", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(RpcMcp.layer(CountRpcs, { client: countClient, expose: ["Count"] }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const result = yield* session.callTool({ name: "Count", arguments: { to: 3 }, _meta: { progressToken: "t1" } })
      assert.deepStrictEqual(result.structuredContent, { count: 3, last: 3 })
      const notifications = yield* Queue.takeAll(session.notifications)
      const progress = Array.filter(notifications, (n) => n.method === "notifications/progress")
      assert.strictEqual(progress.length, 3)
    }).pipe(Effect.scoped)
  )
})

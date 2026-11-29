import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Cause, Effect, Exit, Layer, Predicate, Queue, Ref, Runtime, Schema, Stream, String } from "effect"
import { McpProtocol, McpTest, Tool } from "effect/ai"
import { Command } from "effect/cli"
import { SecureRandom } from "effect/crypto"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { TestConsole } from "effect/testing"
import { ComfyHandlers, ComfyRpcs, ComfySchema, RpcCli, RpcGuards, RpcMcp } from "../src/index.ts"
import { clashes } from "../src/internal/erasedRpc.ts"
import * as FakeComfy from "./FakeComfy.ts"

// Zero bytes make the generated ids predictable: the prompt id, and the
// connection's client id, are both this UUID.
const ZeroRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size))
)
const generatedId = "00000000-0000-4000-8000-000000000000"

const Handlers = ComfyHandlers.layer.pipe(Layer.provideMerge(FakeComfy.layer), Layer.provide(ZeroRandom))

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const token = FakeComfy.token
const authorization = { authorization: "Bearer s3cret" }
const Env = Layer.mergeAll(Handlers, RpcGuards.layerBearerToken(token), NodeServices.layer, TestConsole.layer)

const client = RpcTest.makeClient(ComfyRpcs.ComfyRpcs, { flatten: true })

// The same procedures and handlers behind the bearer token check.
const Guarded = ComfyRpcs.ComfyRpcs.middleware(RpcGuards.BearerToken)
const guardedClient = RpcTest.makeClient(Guarded, { flatten: true })

const sentBodies = Effect.gen(function* () {
  const { posts } = yield* FakeComfy.Fake
  return Array.map(
    Array.filter(yield* Ref.get(posts), (post) => post.path === "/prompt"),
    (post) => post.body
  )
})

const runCli = (args: ReadonlyArray<string>, expose: ReadonlyArray<"GetSystemStats" | "QueuePrompt" | "Interrupt">) =>
  Effect.gen(function* () {
    const cli = RpcCli.make(ComfyRpcs.ComfyRpcs, { name: "comfy", client: yield* client, expose })
    yield* Command.runWith(cli, { version: "0.0.0" })(args)
  }).pipe(Effect.scoped)

const both = ["GetSystemStats", "QueuePrompt"] as const

const workflow = { "3": { class_type: "KSampler", inputs: { seed: 1 } } }
const workflowJson = '{"3":{"class_type":"KSampler","inputs":{"seed":1}}}'
const badWorkflow = { "9": { class_type: "BadNode" } }
const promptId = ComfySchema.NewPromptId.make("3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b")

layer(Env, { buildPerTest: true })("ComfyRpcs", (it) => {
  it.effect("calls ComfyUI through the in-process client", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.devices[0]?.type, "cuda")
      const queued = yield* comfy("QueuePrompt", { workflow })
      assert.deepStrictEqual(queued, { promptId: generatedId, number: 0 })
      const rejected = yield* comfy("QueuePrompt", { workflow: badWorkflow }).pipe(Effect.flip)
      assert.instanceOf(rejected, ComfySchema.PromptValidationError)
    }).pipe(Effect.scoped)
  )

  it.effect("queues under the caller's prompt id and accepts only lowercase UUIDs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      assert.deepStrictEqual(yield* comfy("QueuePrompt", { workflow, promptId }), { promptId, number: 0 })
      assert.isFalse(Schema.is(ComfySchema.NewPromptId)(String.toUpperCase(promptId)))
      assert.isFalse(Schema.is(ComfySchema.NewPromptId)("abc-123"))
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("QueuePrompt retries", (it) => {
  it.effect("does not post again when ComfyUI queued the prompt before the connection failed", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsReply" } }, promptId })
      assert.deepStrictEqual(queued, { promptId, number: 0 })
      assert.strictEqual((yield* sentBodies).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("posts once more under the same id when the prompt never arrived", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queued = yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "DropsRequest" } } })
      assert.deepStrictEqual(queued, { promptId: generatedId, number: 0 })
      // The first request never reached ComfyUI; the second arrived under the same id.
      const bodies = yield* sentBodies
      assert.strictEqual(bodies.length, 1)
      assert.deepInclude(bodies[0], { prompt_id: generatedId })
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
class BoomRpcs extends RpcGroup.make(Rpc.make("Boom"), Rpc.make("BoomWhileInterrupted")).middleware(
  RpcGuards.HideDefects
) {}

const secret = new Error("could not read /home/tim/secrets.json")

const BoomHandlers = BoomRpcs.toLayer({
  Boom: () => Effect.die(secret),
  BoomWhileInterrupted: () => Effect.failCause(Cause.combine(Cause.die(secret), Cause.interrupt()))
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

  it.effect("hides a defect that came with an interruption", () =>
    Effect.gen(function* () {
      const boom = yield* RpcTest.makeClient(BoomRpcs, { flatten: true })
      const exit = yield* boom("BoomWhileInterrupted", undefined).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.notInclude(Cause.pretty(exit.cause), "secrets.json")
      }
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("RpcCli", (it) => {
  it.effect("derives a subcommand and flags from each procedure", () =>
    Effect.gen(function* () {
      yield* runCli(["queue-prompt", "--workflow", workflowJson, "--front", "true"], both)
      const [line] = yield* TestConsole.logLines
      assert.deepStrictEqual(yield* parseJson(line), { promptId: generatedId, number: 0 })
      assert.deepStrictEqual(yield* sentBodies, [
        { prompt: workflow, front: true, prompt_id: generatedId, client_id: generatedId }
      ])
    })
  )

  it.effect("takes the payload as --json, with flags overriding its fields", () =>
    Effect.gen(function* () {
      const json = `{"workflow":${workflowJson},"front":false,"promptId":"${promptId}"}`
      yield* runCli(["queue-prompt", "--json", json, "--front", "true"], both)
      assert.deepStrictEqual(yield* sentBodies, [
        { prompt: workflow, front: true, prompt_id: promptId, client_id: generatedId }
      ])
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

  it.effect("runs a procedure that can change data only with --yes", () =>
    Effect.gen(function* () {
      const { posts } = yield* FakeComfy.Fake
      const interrupts = Effect.map(
        Ref.get(posts),
        Array.filter((post) => post.path === "/interrupt")
      )
      const error = yield* runCli(["interrupt"], ["Interrupt"]).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ConfirmationRequired)
      assert.strictEqual(
        error.message,
        "interrupt can change or delete data on the server. Run it again with --yes to go ahead."
      )
      assert.deepStrictEqual(yield* interrupts, [])
      yield* runCli(["interrupt", "--yes"], ["Interrupt"])
      assert.strictEqual((yield* interrupts).length, 1)
      // A read-only procedure has no --yes to give.
      yield* runCli(["get-system-stats"], ["GetSystemStats"])
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runCli(["get-system-stats", "--yes"], ["GetSystemStats"]))))
    })
  )

  it.effect("only adds subcommands for the exposed procedures", () =>
    Effect.gen(function* () {
      yield* runCli(["--help"], ["GetSystemStats"])
      const help = Array.join(
        Array.filter(yield* TestConsole.logLines, (line) => Predicate.isString(line)),
        "\n"
      )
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
      assert.isTrue(Predicate.isString(line) && String.includes("RTX 4090")(line))
    }).pipe(Effect.scoped)
  )

  it.effect("prints an error from the server's middleware like a declared one", () =>
    Effect.gen(function* () {
      const cli = RpcCli.make(Guarded, { name: "comfy", client: yield* guardedClient, expose: ["GetSystemStats"] })
      const error = yield* Command.runWith(cli, { version: "0.0.0" })(["get-system-stats"]).pipe(Effect.flip)
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      const [line] = yield* TestConsole.errorLines
      assert.isTrue(Predicate.isString(line) && String.includes('"Unauthorized"')(line))
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("clashes", (it) => {
  it.effect("names each item with the one before it that takes the same name", () =>
    Effect.sync(() => {
      const problems = clashes(
        ["a", "B", "b", "A", "c"],
        (name) => String.toLowerCase(name),
        (x, y, name) => `${x}+${y}=${name}`
      )
      assert.deepStrictEqual(problems, ["a+A=a", "B+b=b"])
    })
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
        const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
        assert.instanceOf(error, RpcCli.DefinitionError)
        assert.deepStrictEqual(error.problems, ['Show: field "help" would be --help, which the CLI reserves'])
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
      assert.deepStrictEqual(ok.structuredContent, { promptId: generatedId, number: 0 })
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
      assert.deepStrictEqual(
        clash,
        new RpcMcp.DefinitionError({ problems: ['"models.list" and "models_list" would both be the tool models_list'] })
      )
      const long = yield* connect([longTag]).pipe(Effect.flip)
      assert.deepStrictEqual(
        long,
        new RpcMcp.DefinitionError({ problems: [`tool name "${longTag}" is longer than 64 characters`] })
      )
      const unknown = yield* connect(["Nope"]).pipe(Effect.flip)
      assert.deepStrictEqual(
        unknown,
        new RpcMcp.DefinitionError({ problems: ['"Nope" is not a procedure of the group'] })
      )
    }).pipe(Effect.scoped)
  )
})

// Streaming procedures go through the same adapters: the CLI prints one line per
// element, MCP sends progress and returns the count and last element.
class CountRpcs extends RpcGroup.make(
  Rpc.make("Count", { payload: { to: Schema.Int }, success: Schema.Int, stream: true }).annotate(Tool.Readonly, true)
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

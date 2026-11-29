import { assert, layer } from "@effect/vitest"
import { Array, Effect, Queue, Schema, String } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { ComfyRpcs } from "../../src/index.ts"
import { RpcMcp } from "../../src/mcp/index.ts"
import {
  authorization,
  client,
  CountHandlers,
  CountRpcs,
  countClient,
  Env,
  Guarded,
  guardedClient,
  badWorkflow,
  generatedId,
  workflow
} from "../ComfyRpcEnv.ts"

const both = ["GetSystemStats", "QueuePrompt"] as const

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

layer(CountHandlers)("streaming procedures", (it) => {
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

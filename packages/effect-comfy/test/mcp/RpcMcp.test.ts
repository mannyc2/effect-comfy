import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Effect, Option, Predicate, Queue, Record, Ref, Result, Schema, String } from "effect"
import { McpSchema, McpProtocol, McpTest } from "effect/ai"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { ComfyError, ComfyRpcs } from "../../src/index.ts"
import { RpcMcp } from "../../src/mcp/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import * as Png from "../../src/testing/internal/png.ts"
import {
  AssetsEnv,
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
  promptId,
  workflow
} from "../ComfyRpcEnv.ts"

const both = ["GetSystemStats", "QueuePrompt"] as const

// The text of a tool result's one content block.
const textOf = (result: McpSchema.CallToolResult) =>
  Effect.map(
    Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ text: Schema.String })]))(result.content),
    ([{ text }]) => text
  )

const parseValidationError = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(ComfyError.PromptValidationError))
)

// The progress notifications a call sent, in order.
const ProgressSent = Schema.Array(
  Schema.Struct({
    method: Schema.Literal("notifications/progress"),
    payload: Schema.Struct({ progress: Schema.Finite, message: Schema.optional(Schema.String) })
  })
)

const progressSent = (notifications: ReadonlyArray<McpSchema.ServerNotificationEncoded>) =>
  Schema.decodeEffect(ProgressSent)(
    Array.filter(notifications, (notification) => notification.method === "notifications/progress")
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
      assert.deepStrictEqual(ok.structuredContent, { promptId: generatedId, queueNumber: 0 })
      const failed = yield* session.callTool({ name: "QueuePrompt", arguments: { workflow: badWorkflow } })
      assert.isTrue(failed.isError)
      // The whole error, not only its message: the agent needs the node errors to fix the workflow.
      const error = yield* parseValidationError(yield* textOf(failed))
      assert.strictEqual(error.errorType, "prompt_outputs_failed_validation")
      assert.deepInclude(error.nodeErrors["9"], { classType: "BadNode", dependentOutputs: ["9"] })
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a preview's bytes out of its progress messages", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: ["Run"] }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const result = yield* session.callTool({
        name: "Run",
        arguments: { workflow, previews: true },
        _meta: { progressToken: "run" }
      })
      assert.notStrictEqual(result.isError, true)
      const progress = yield* progressSent(yield* Queue.takeAll(session.notifications))
      // One notification for each event, a preview's included, so the count still rises by one.
      assert.deepStrictEqual(
        Array.map(progress, ({ payload }) => payload.progress),
        Array.range(1, progress.length)
      )
      // The preview's notification has no message, and no message is a preview.
      const messages = Array.map(progress, ({ payload }) => payload.message)
      assert.isTrue(Array.some(messages, (message) => message === undefined))
      assert.isFalse(Array.some(messages, (message) => message !== undefined && String.includes(message, '"Preview"')))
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

  it.effect("preserves call-time context when evaluating custom headers", () =>
    Effect.gen(function* () {
      const sawRequestContext = yield* Ref.make(false)
      const headers = Effect.gen(function* () {
        const request = yield* Effect.serviceOption(McpSchema.McpRequestContext)
        yield* Ref.set(sawRequestContext, Option.isSome(request))
        return authorization
      })
      const session = yield* McpTest.makeClient(
        RpcMcp.layer(Guarded, { client: guardedClient, expose: ["GetSystemStats"], headers }),
        { protocols: [McpProtocol.v2025_11_25] }
      )
      const result = yield* session.callTool({ name: "GetSystemStats", arguments: {} })
      assert.notStrictEqual(result.isError, true)
      assert.isTrue(yield* Ref.get(sawRequestContext))
    }).pipe(Effect.scoped)
  )

  it.effect("maps binary Uint8Array image procedures like GetImage to MCP ImageContent", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: ["GetImage"] }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const result = yield* session.callTool({
        name: "GetImage",
        arguments: FakeComfy.outputImage
      })
      assert.notStrictEqual(result.isError, true)
      assert.strictEqual(result.content.length, 1)
      const [block] = result.content
      assert.strictEqual(block?.type, "image")
      if (block?.type === "image") {
        assert.strictEqual(block.mimeType, "image/png")
        assert.isTrue(Bytes.Equivalence(block.data, FakeComfy.imageBytes))
      }
    }).pipe(Effect.scoped)
  )
})

// Tool names and output shapes MCP requires.
const longTag = String.repeat("x", 65)

class ModelRpcs extends RpcGroup.make(
  Rpc.make("models.list", { success: Schema.Array(Schema.String) }),
  Rpc.make("models_list", { success: Schema.Array(Schema.String) }),
  Rpc.make("models.clear"),
  Rpc.make(longTag)
) {}

const ModelHandlers = ModelRpcs.toLayer({
  "models.list": () => Effect.succeed(["sdxl", "flux"]),
  models_list: () => Effect.succeed([]),
  "models.clear": () => Effect.void,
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

  it.effect("returns nothing for a procedure without a success value, rather than { value: null }", () =>
    Effect.gen(function* () {
      const session = yield* connect(["models.clear"])
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => [tool.name, tool.outputSchema]),
        [["models_clear", undefined]]
      )
      const result = yield* session.callTool({ name: "models_clear", arguments: {} })
      assert.notStrictEqual(result.isError, true)
      assert.isUndefined(result.structuredContent)
      assert.deepStrictEqual(result.content, [])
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

// Payloads of every shape: an object without fields, a class, a union of
// objects, and values that are not an object, or may be something else.
class Point extends Schema.Class<Point, { readonly brand: unique symbol }>("Point")({
  x: Schema.Finite,
  y: Schema.Finite
}) {}

class ShapeRpcs extends RpcGroup.make(
  Rpc.make("Tick", { payload: {}, success: Schema.Struct({ ticked: Schema.Boolean }) }),
  Rpc.make("Ping", { payload: Schema.Undefined, success: Schema.Struct({ pong: Schema.Boolean }) }),
  Rpc.make("Plot", { payload: Point, success: Schema.Struct({ at: Schema.String }) }),
  Rpc.make("Find", {
    payload: Schema.Union([
      Schema.Struct({ by: Schema.Literal("id"), value: Schema.Int }),
      Schema.Struct({ by: Schema.Literal("name"), value: Schema.String, exact: Schema.optionalKey(Schema.Boolean) })
    ]),
    success: Schema.Struct({ found: Schema.Unknown })
  }),
  Rpc.make("Shout", { payload: Schema.String, success: Schema.String }),
  Rpc.make("Say", { payload: Schema.Union([Schema.String, Schema.Struct({ word: Schema.String })]) })
) {}

const ShapeHandlers = ShapeRpcs.toLayer({
  Tick: () => Effect.succeed({ ticked: true }),
  Ping: () => Effect.succeed({ pong: true }),
  Plot: (point) => Effect.succeed({ at: `${point.x},${point.y}` }),
  Find: (query) => Effect.succeed({ found: query }),
  Shout: (word) => Effect.succeed(String.toUpperCase(word)),
  Say: () => Effect.void
})

const shapes = (expose: ReadonlyArray<"Tick" | "Ping" | "Plot" | "Find" | "Shout" | "Say">) =>
  McpTest.makeClient(RpcMcp.layer(ShapeRpcs, { client: RpcTest.makeClient(ShapeRpcs, { flatten: true }), expose }), {
    protocols: [McpProtocol.v2025_11_25]
  })

layer(ShapeHandlers)("RpcMcp payloads", (it) => {
  it.effect("gives an object payload without fields or Schema.Undefined an object input schema, as MCP requires", () =>
    Effect.gen(function* () {
      const session = yield* shapes(["Tick", "Ping", "Plot"])
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => tool.inputSchema.type),
        ["object", "object", "object"]
      )
      const ticked = yield* session.callTool({ name: "Tick", arguments: {} })
      assert.deepStrictEqual(ticked.structuredContent, { ticked: true })
      const pinged = yield* session.callTool({ name: "Ping", arguments: {} })
      assert.deepStrictEqual(pinged.structuredContent, { pong: true })
      const plotted = yield* session.callTool({ name: "Plot", arguments: { x: 1, y: 2 } })
      assert.deepStrictEqual(plotted.structuredContent, { at: "1,2" })
    }).pipe(Effect.scoped)
  )

  // An input schema with `anyOf` at its root is one some model providers refuse.
  it.effect("takes a union of objects as one object with the fields of them all, and refuses a mix of them", () =>
    Effect.gen(function* () {
      const session = yield* shapes(["Find"])
      const { tools } = yield* session.listTools()
      const schema = tools[0]?.inputSchema
      assert.strictEqual(schema?.type, "object")
      assert.isFalse(Predicate.hasProperty(schema, "anyOf"))
      assert.deepStrictEqual(Record.keys(schema?.properties ?? {}), ["by", "value", "exact"])
      assert.deepStrictEqual(schema?.required, ["by", "value"])
      const query = { by: "name", value: "fox", exact: true }
      const found = yield* session.callTool({ name: "Find", arguments: query })
      assert.deepStrictEqual(found.structuredContent, { found: query })
      const mixed = yield* session.callTool({ name: "Find", arguments: { by: "id", value: "fox" } })
      assert.isTrue(mixed.isError)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with a DefinitionError for a payload that is not an object, or may be something else", () =>
    Effect.gen(function* () {
      const error = yield* shapes(["Shout", "Say"]).pipe(Effect.flip)
      assert.deepStrictEqual(
        error,
        new RpcMcp.DefinitionError({
          problems: [
            '"Shout" takes a payload that is not an object, and an MCP tool takes its arguments as one',
            '"Say" takes a payload that is not an object, and an MCP tool takes its arguments as one'
          ]
        })
      )
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("the Interrupt tool", (it) => {
  it.effect("interrupts the prompt named, or any when asked, and nothing when given neither or both", () =>
    Effect.gen(function* () {
      const { posted } = yield* FakeComfy.Fake
      const session = yield* McpTest.makeClient(RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: ["Interrupt"] }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(tools[0]?.inputSchema.properties, {
        promptId: { type: "string", minLength: 1, description: "Interrupt only if this prompt is the one running" },
        any: {
          type: "boolean",
          enum: [true],
          description: "Interrupt whatever runs, which may be someone else's prompt"
        }
      })

      const interrupt = (target: Readonly<Record<string, unknown>>) =>
        session.callTool({ name: "Interrupt", arguments: target })
      for (const target of [{ promptId }, { any: true }]) {
        assert.isNotTrue((yield* interrupt(target)).isError)
      }
      for (const [target, message] of [
        [{}, "Give promptId, or any to interrupt whatever runs"],
        [{ promptId: "" }, "Give promptId, or any to interrupt whatever runs"],
        [{ promptId, any: true }, "Give either promptId or any, not both"]
      ] as const) {
        const refused = yield* interrupt(target)
        assert.isTrue(refused.isError)
        assert.include(yield* textOf(refused), message)
      }
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }, {}])
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("an argument a tool does not have", (it) => {
  it.effect("is refused by its name", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: ["GetHistory"] }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const misspelled = yield* session.callTool({ name: "GetHistory", arguments: { promptID: promptId } })
      assert.isTrue(misspelled.isError)
      assert.include(yield* textOf(misspelled), "promptID")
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

layer(Env, { buildPerTest: true })("SearchNodes, UploadImage and UploadMask MCP tools", (it) => {
  // An upload under a name ComfyUI already has, with overwrite, replaces that file.
  it.effect("tells an agent the uploads can destroy data", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(
        RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose: ["UploadImage", "UploadMask"] }),
        { protocols: [McpProtocol.v2025_11_25] }
      )
      const { tools } = yield* session.listTools()
      assert.deepStrictEqual(
        Array.map(tools, (tool) => [tool.name, tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint]),
        [
          ["UploadImage", false, true],
          ["UploadMask", false, true]
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("exposes SearchNodes and base64 UploadImage/UploadMask round-trip over MCP", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(
        RpcMcp.layer(ComfyRpcs.ComfyRpcs, {
          client,
          expose: ["SearchNodes", "UploadImage", "UploadMask", "GetImage"]
        }),
        { protocols: [McpProtocol.v2025_11_25] }
      )

      const searched = yield* session.callTool({
        name: "SearchNodes",
        arguments: { query: "sampler", limit: 5 }
      })
      assert.notStrictEqual(searched.isError, true)
      const decodedSearch = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          total: Schema.Int,
          nodes: Schema.Array(Schema.Struct({ name: Schema.String }))
        })
      )(searched.structuredContent)
      assert.isTrue(decodedSearch.total >= 1)
      assert.isTrue(Array.some(decodedSearch.nodes, (node) => node.name === "KSampler"))

      const base64Image = yield* Schema.encodeEffect(Schema.toCodecJson(Schema.Uint8Array))(FakeComfy.imageBytes)
      const uploaded = yield* session.callTool({
        name: "UploadImage",
        arguments: { filename: "mcp.png", image: base64Image, subfolder: "agent" }
      })
      assert.notStrictEqual(uploaded.isError, true)
      const ref = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ filename: Schema.String, subfolder: Schema.String, type: Schema.String })
      )(uploaded.structuredContent)
      assert.strictEqual(ref.filename, "mcp.png")
      assert.strictEqual(ref.subfolder, "agent")

      const masked = yield* session.callTool({
        name: "UploadMask",
        arguments: {
          filename: "mcp-mask.png",
          image: base64Image,
          originalRef: ref,
          subfolder: "agent",
          type: "input"
        }
      })
      assert.notStrictEqual(masked.isError, true)
      const fetched = yield* session.callTool({
        name: "GetImage",
        arguments: { filename: "mcp-mask.png", subfolder: "agent", type: "input" }
      })
      assert.notStrictEqual(fetched.isError, true)
      const [img] = fetched.content
      assert.strictEqual(img?.type, "image")
      if (img?.type === "image") {
        // ComfyUI writes the original anew with the mask's alpha: here, the same pixels.
        const [stored, sent] = yield* Effect.all([Png.decode(img.data), Png.decode(FakeComfy.imageBytes)])
        assert.isTrue(Option.isSome(stored))
        assert.deepStrictEqual(
          Option.map(stored, (image) => [...image.samples]),
          Option.map(sent, (image) => [...image.samples])
        )
      }
    }).pipe(Effect.scoped)
  )
})

layer(AssetsEnv, { buildPerTest: true })("asset MCP tools", (it) => {
  const session = McpTest.makeClient(
    RpcMcp.layer(ComfyRpcs.ComfyRpcs, {
      client,
      expose: [
        "ListAssets",
        "GetAsset",
        "GetAssetContent",
        "HasAssetHash",
        "UploadAsset",
        "CreateAssetFromHash",
        "UpdateAsset",
        "DeleteAsset",
        "ListAssetTags",
        "RefineAssetTags",
        "AddAssetTags",
        "RemoveAssetTags"
      ]
    }),
    { protocols: [McpProtocol.v2025_11_25] }
  )

  it.effect("tell an agent which only read, and which can destroy data", () =>
    Effect.gen(function* () {
      const { tools } = yield* (yield* session).listTools()
      const [writes, reads] = Array.partition(tools, (tool) =>
        tool.annotations?.readOnlyHint === true ? Result.fail(tool.name) : Result.succeed(tool)
      )
      assert.deepStrictEqual(reads, [
        "ListAssets",
        "GetAsset",
        "GetAssetContent",
        "HasAssetHash",
        "ListAssetTags",
        "RefineAssetTags"
      ])
      assert.deepStrictEqual(
        Array.map(writes, (tool) => [tool.name, tool.annotations?.destructiveHint]),
        [
          ["UploadAsset", false],
          ["CreateAssetFromHash", false],
          ["UpdateAsset", true],
          ["DeleteAsset", true],
          ["AddAssetTags", false],
          ["RemoveAssetTags", true]
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("take a file as base64, give an image back, and answer a missing asset as an error", () =>
    Effect.gen(function* () {
      const { callTool } = yield* session
      const content = yield* Schema.encodeEffect(Schema.toCodecJson(Schema.Uint8Array))(FakeComfy.imageBytes)
      const uploaded = yield* callTool({
        name: "UploadAsset",
        arguments: { content, filename: "mcp.png", tags: ["input"], userMetadata: { by: "an agent" } }
      })
      const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(uploaded.structuredContent)
      const listed = yield* callTool({ name: "ListAssets", arguments: { tagsAll: ["input"] } })
      const { assets } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ assets: Schema.Tuple([Schema.Struct({ id: Schema.String, name: Schema.String })]) })
      )(listed.structuredContent)
      assert.deepStrictEqual(assets, [{ id, name: "mcp.png" }])

      const [image] = (yield* callTool({ name: "GetAssetContent", arguments: { id } })).content
      assert.isTrue(image?.type === "image" && Bytes.Equivalence(image.data, FakeComfy.imageBytes))

      yield* callTool({ name: "DeleteAsset", arguments: { id } })
      const missing = yield* callTool({ name: "GetAsset", arguments: { id } })
      assert.isTrue(missing.isError)
      assert.include(yield* textOf(missing), "AssetNotFound")
    }).pipe(Effect.scoped)
  )
})

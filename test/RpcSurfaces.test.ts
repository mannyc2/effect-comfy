import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Exit, Layer, Predicate, Queue, Ref, Schema, Stream, String } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { Command } from "effect/cli"
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { TestConsole } from "effect/testing"
import { ComfyClient, ComfyHandlers, ComfyRpcs, RpcCli, RpcMcp } from "../src/index.ts"

// A fake ComfyUI: answers the two endpoints the proof of concept uses and
// records the bodies it was sent.
class Sent extends Context.Service<Sent, Ref.Ref<ReadonlyArray<string>>>()("test/Sent") {}

const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const systemStats = {
  system: { os: "posix", python_version: "3.12.9", comfyui_version: "0.3.40", ram_total: 1 },
  devices: [{ name: "cuda:0 RTX 4090", type: "cuda", index: 0, vram_total: 24, vram_free: 20 }]
}

const FakeComfy = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const sent = yield* Sent
    return HttpClient.make((request) =>
      Effect.gen(function* () {
        const url = new URL(request.url)
        const respond = (status: number, body: unknown) =>
          HttpClientResponse.fromWeb(request, Response.json(body, { status }))
        if (url.pathname === "/system_stats") {
          return respond(200, systemStats)
        }
        const body = request.body
        if (url.pathname === "/prompt" && body instanceof HttpBody.Uint8Array) {
          const text = new TextDecoder().decode(body.body)
          yield* Ref.update(sent, (all) => [...all, text])
          return String.includes("BadNode")(text)
            ? respond(400, {
                error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation" },
                node_errors: { "9": { errors: [{ message: "Required input is missing" }] } }
              })
            : respond(200, { prompt_id: "abc-123", number: 7, node_errors: {} })
        }
        return respond(404, {})
      })
    )
  })
).pipe(Layer.provideMerge(Layer.effect(Sent, Ref.make<ReadonlyArray<string>>([]))))

const Handlers = ComfyHandlers.layer.pipe(
  Layer.provideMerge(FakeComfy),
  Layer.provide(ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") }))
)

const CliEnv = Layer.mergeAll(Handlers, NodeServices.layer, TestConsole.layer)

const client = RpcTest.makeClient(ComfyRpcs.ComfyRpcs, { flatten: true })

const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const cli = RpcCli.make(ComfyRpcs.ComfyRpcs, { name: "comfy", client: yield* client })
    yield* Command.runWith(cli, { version: "0.0.0" })(args)
  }).pipe(Effect.scoped)

const workflow = { "3": { class_type: "KSampler", inputs: { seed: 1 } } }
const workflowJson = '{"3":{"class_type":"KSampler","inputs":{"seed":1}}}'
const badWorkflow = { "9": { class_type: "BadNode" } }

layer(Handlers)("ComfyRpcs", (it) => {
  it.effect("calls ComfyUI through the in-process client", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats", undefined)
      assert.strictEqual(stats.devices[0]?.name, "cuda:0 RTX 4090")
      const queued = yield* comfy("QueuePrompt", { workflow })
      assert.deepStrictEqual(queued, { promptId: "abc-123", number: 7 })
      const rejected = yield* comfy("QueuePrompt", { workflow: badWorkflow }).pipe(Effect.flip)
      assert.instanceOf(rejected, ComfyRpcs.PromptValidationError)
    }).pipe(Effect.scoped)
  )
})

layer(CliEnv)("RpcCli", (it) => {
  it.effect("derives a subcommand and flags from each procedure", () =>
    Effect.gen(function* () {
      yield* runCli(["queue-prompt", "--workflow", workflowJson, "--front", "true"])
      const [line] = yield* TestConsole.logLines
      assert.deepStrictEqual(yield* parseJson(line), { promptId: "abc-123", number: 7 })
      const [body] = yield* Ref.get(yield* Sent)
      assert.deepStrictEqual(yield* parseJson(body), { prompt: workflow, front: true })
    })
  )

  it.effect("prints a declared error to stderr and fails", () =>
    Effect.gen(function* () {
      const exit = yield* runCli(["queue-prompt", "--workflow", '{"9":{"class_type":"BadNode"}}']).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit))
      const [line] = yield* TestConsole.errorLines
      assert.isTrue(Predicate.isString(line) && String.includes("PromptValidationError")(line))
    })
  )
})

layer(Handlers)("RpcMcp", (it) => {
  const mcp = McpTest.makeClient(RpcMcp.layer(ComfyRpcs.ComfyRpcs, client), {
    protocols: [McpProtocol.v2025_11_25]
  })

  it.effect("exposes each procedure as a tool with its description and hints", () =>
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

  it.effect("calls a tool and maps a declared error to an error result", () =>
    Effect.gen(function* () {
      const session = yield* mcp
      const ok = yield* session.callTool({ name: "QueuePrompt", arguments: { workflow } })
      assert.deepStrictEqual(ok.structuredContent, { promptId: "abc-123", number: 7 })
      const failed = yield* session.callTool({ name: "QueuePrompt", arguments: { workflow: badWorkflow } })
      assert.isTrue(failed.isError)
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
      const cli = RpcCli.make(CountRpcs, { name: "count", client: yield* countClient })
      yield* Command.runWith(cli, { version: "0.0.0" })(["count", "--to", "3"])
      assert.deepStrictEqual(yield* TestConsole.logLines, ["1", "2", "3"])
    }).pipe(Effect.scoped)
  )

  it.effect("send MCP progress and return the count and last element", () =>
    Effect.gen(function* () {
      const session = yield* McpTest.makeClient(RpcMcp.layer(CountRpcs, countClient), {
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

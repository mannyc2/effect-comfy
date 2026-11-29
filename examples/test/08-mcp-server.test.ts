import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { ComfyClient } from "effect-comfy"
import { templates, tools } from "../src/08-mcp-server.ts"
import { FakeComfyLive } from "./fake.ts"
import { lastQueuedInputs } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive))

// An MCP client talking to the example's tools in memory, as an agent would.
const agent = Effect.gen(function* () {
  const templateTools = yield* templates(["txt2img.json"])
  return yield* McpTest.makeClient(tools(templateTools), { protocols: [McpProtocol.v2025_11_25] })
})

layer(Env, { buildPerTest: true })("08-mcp-server", (it) => {
  it.effect("offers the chosen procedures, and one tool per saved workflow", () =>
    Effect.gen(function* () {
      const { tools: listed } = yield* (yield* agent).listTools()
      assert.sameMembers(
        Array.map(listed, (tool) => tool.name),
        ["GetSystemStats", "ListModels", "GetQueue", "Interrupt", "txt2img"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("runs a workflow tool with the agent's arguments", () =>
    Effect.gen(function* () {
      const result = yield* (yield* agent).callTool({ name: "txt2img", arguments: { prompt: "a fox" } })
      assert.isNotTrue(result.isError)
      // txt2img.json's settings map `prompt` to the positive prompt, node 6.
      const inputs = yield* lastQueuedInputs("6")
      assert.strictEqual(inputs["text"], "a fox")
    }).pipe(Effect.scoped)
  )
})

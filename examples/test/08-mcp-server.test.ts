import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer } from "effect"
import { McpTest } from "effect/ai"
import { ComfyClient } from "effect-comfy"
import { protocols, templates, tools } from "../src/08-mcp-server.ts"
import { FakeComfyLive } from "./fake.ts"
import { lastQueuedInputs } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive))

// An MCP client talking to the example's tools in memory, as an agent would,
// in one of the versions the example's server speaks (by default the first).
const agent = Effect.fnUntraced(function* (protocolVersion?: (typeof protocols)[number]["protocolVersion"]) {
  const templateTools = yield* templates(["txt2img.json"])
  return yield* McpTest.makeClient(tools(templateTools), { protocols, protocolVersion })
})

layer(Env, { buildPerTest: true })("08-mcp-server", (it) => {
  it.effect("offers the chosen procedures, and one tool per saved workflow, at each version MCP clients ask for", () =>
    Effect.gen(function* () {
      for (const version of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const) {
        const { tools: listed } = yield* (yield* agent(version)).listTools()
        assert.sameMembers(
          Array.map(listed, (tool) => tool.name),
          ["GetSystemStats", "ListModels", "GetQueue", "Interrupt", "txt2img"],
          version
        )
      }
    }).pipe(Effect.scoped)
  )

  it.effect("runs a workflow tool with the agent's arguments", () =>
    Effect.gen(function* () {
      const result = yield* (yield* agent()).callTool({ name: "txt2img", arguments: { prompt: "a fox" } })
      assert.isNotTrue(result.isError)
      // txt2img.json's settings map `prompt` to the positive prompt, node 6.
      const inputs = yield* lastQueuedInputs("6")
      assert.strictEqual(inputs["text"], "a fox")
    }).pipe(Effect.scoped)
  )
})

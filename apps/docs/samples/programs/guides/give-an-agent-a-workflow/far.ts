// @name agent.ts
// @beside guides/give-an-agent-a-workflow/http
// @env POSTCARDS_TOKEN a-long-secret
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import {
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Redacted
} from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient } from "effect/http"

const Postcards = Layer.unwrap(
  Effect.gen(function* () {
    const token = yield* Config.Redacted("POSTCARDS_TOKEN")
    return McpClient.layerHttp({
      name: "agent",
      version: "1.0.0",
      url: "http://studio:3000/mcp",
      headers: { authorization: `Bearer ${Redacted.value(token)}` },
      protocol: McpProtocol.v2025_11_25
    })
  })
).pipe(Layer.provide(FetchHttpClient.layer))

const program = Effect.gen(function* () {
  const server = yield* McpClient.McpClient
  const fs = yield* FileSystem.FileSystem
  for (const tool of yield* server.listTools()) {
    yield* Console.log("found", tool.name)
    const wish = { text: "a cabin under the stars", shape: "wide" }
    const answer = yield* server.callTool({ tool, arguments: wish })
    for (const block of answer.content) {
      if (block.type === "image") {
        yield* fs.writeFile("postcard.png", block.data)
      }
    }
  }
})

program.pipe(
  Effect.provide([Postcards, NodeServices.layer]),
  NodeRuntime.runMain
)

// @name agent.ts
// @beside guides/give-an-agent-a-workflow/own
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, FileSystem } from "effect"
import { McpClient } from "effect/ai"
import { Postcards } from "./connection.ts"

const program = Effect.gen(function* () {
  const server = yield* McpClient.McpClient
  const fs = yield* FileSystem.FileSystem
  for (const tool of yield* server.listTools()) {
    yield* Console.log(JSON.stringify(tool.inputSchema.properties))

    const wish = { text: "a lighthouse in a storm", shape: "wide" }
    const answer = yield* server.callTool({ tool, arguments: wish })
    for (const block of answer.content) {
      yield* Console.log("got", block.type)
      if (block.type === "image") {
        yield* fs.writeFile("postcard.png", block.data)
      }
    }
  }
})

program.pipe(Effect.provide(Postcards), NodeRuntime.runMain)

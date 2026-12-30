// @beside guides/give-an-agent-a-workflow/open
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Record } from "effect"
import { McpClient } from "effect/ai"
import { Postcards } from "./connection.ts"

const program = Effect.gen(function* () {
  const server = yield* McpClient.McpClient
  for (const { inputSchema, name } of yield* server.listTools()) {
    yield* Console.log(name, "takes")
    for (const input of Record.keys(inputSchema.properties ?? {})) {
      yield* Console.log(" ", input)
    }
  }
})

program.pipe(Effect.provide(Postcards), NodeRuntime.runMain)

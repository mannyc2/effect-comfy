// @name agent.ts
// @beside guides/give-an-agent-a-workflow/limited
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { McpClient } from "effect/ai"
import { Postcards } from "./connection.ts"

const wishes = [
  { text: "a red sailboat at sunset", shape: "wide" },
  { text: "a lighthouse in a storm", shape: "round" },
  { text: "a fox in the snow", shape: "square" },
  { text: "a galaxy in a bottle", shape: "square" }
]

const program = Effect.gen(function* () {
  const server = yield* McpClient.McpClient
  const [tool] = yield* server.listTools()
  if (tool === undefined) {
    return
  }
  const ask = Effect.fnUntraced(function* (
    wish: (typeof wishes)[number]
  ) {
    const { content } = yield* server.callTool({
      tool,
      arguments: wish
    })
    for (const block of content) {
      yield* Console.log(
        wish.text,
        "->",
        block.type === "text" ? block.text : block.type
      )
    }
  })
  yield* Effect.forEach(
    wishes,
    (wish) =>
      ask(wish).pipe(
        Effect.catch(({ message }) =>
          Console.error(wish.text, "->", message)
        )
      ),
    { concurrency: wishes.length }
  )
})

program.pipe(Effect.provide(Postcards), NodeRuntime.runMain)

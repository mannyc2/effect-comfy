/** What the tests of MCP tools share: a session with a server, and what a call answers. */
import { Array, Effect, type Layer, Schema } from "effect"
import { McpProtocol, type McpSchema, McpTest } from "effect/ai"

/** A session with an MCP server that has these tools. */
export const connect = <E, R>(tools: Layer.Layer<never, E, R>) =>
  McpTest.makeClient(tools, { protocols: [McpProtocol.v2025_11_25] })

type Result = McpSchema.CallToolResult

/** The texts a call answers with, a line each. */
export const textOf = ({ content }: Result): string =>
  Array.join(
    Array.map(content, (block) => (block.type === "text" ? block.text : block.type)),
    "\n"
  )

/** What a call answers: the tool's value, or the text of its refusal. */
export const answerOf = (result: Result): unknown =>
  result.isError === true ? `refused: ${textOf(result)}` : result.structuredContent

const parseError = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

/** The declared error a call answers with, whole, as an agent reads it. */
export const errorOf = Effect.fnUntraced(function* (result: Result) {
  return result.isError === true
    ? yield* Effect.orDie(parseError(textOf(result)))
    : { answered: result.structuredContent }
})

/** The pictures a call answers with. */
export const picturesOf = ({ content }: Result) => Array.filter(content, (block) => block.type === "image")

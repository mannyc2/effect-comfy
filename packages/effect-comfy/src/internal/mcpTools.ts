/**
 * What the MCP adapters share: the headers sent with each call, tool names,
 * and how a streaming tool reports. `RpcMcp` uses it for procedures and
 * `TemplateTools` for templates, so both behave the same to an agent.
 */
import { Array, Effect, Option, Predicate, Ref, Result, Schema, Stream, String } from "effect"
import { McpSchema, type McpServer } from "effect/ai"
import { Headers, HttpServerRequest } from "effect/http"
import { clashes } from "./erasedRpc.ts"

/**
 * The tool name for a procedure tag or template name: characters other than
 * letters, digits, `_` and `-` become `_`.
 */
export const toolName = (name: string): string => String.replace(/[^A-Za-z0-9_-]/g, "_")(name)

/** The longest tool name MCP clients and model providers accept. */
export const MAX_TOOL_NAME = 64

/**
 * What is wrong with the tool names of `names` (procedure tags or template
 * names): a name too long, or two names that become one tool.
 */
export const toolNameProblems = (names: ReadonlyArray<string>): ReadonlyArray<string> => {
  const tools = Array.map(names, (name) => ({ name, tool: toolName(name) }))
  return [
    ...Array.filterMap(tools, ({ tool }) =>
      tool.length > MAX_TOOL_NAME
        ? Result.succeed(`tool name "${tool}" is longer than ${MAX_TOOL_NAME} characters`)
        : Result.failVoid
    ),
    ...clashes(
      tools,
      ({ tool }) => tool,
      (earlier, later, tool) => `"${earlier.name}" and "${later.name}" would both be the tool ${tool}`
    )
  ]
}

/** The `authorization` header of the MCP request, when it came over HTTP. */
export const requestHeaders: Effect.Effect<Headers.Input> = Effect.map(
  Effect.serviceOption(HttpServerRequest.HttpServerRequest),
  Option.match({
    onNone: () => ({}),
    onSome: (request) =>
      Option.match(Headers.get(request.headers, "authorization"), {
        onNone: () => ({}),
        onSome: (authorization) => ({ authorization })
      })
  })
)

/** What a streaming tool returns: how many elements arrived and the last one. */
export const streamSummary = <S extends Schema.Top>(element: S) =>
  Schema.Struct({
    count: Schema.Finite,
    last: Schema.optional(element)
  })

const progressTokenOf = (context: McpSchema.McpRequestContext["Service"]): string | number | undefined => {
  const token: unknown = context.requestMetadata?.["progressToken"]
  return Predicate.isString(token) || Predicate.isNumber(token) ? token : undefined
}

/**
 * Runs a stream to the end, sending each element as a progress notification
 * when the caller asked for progress, and returns the summary.
 */
export const summarize = Effect.fnUntraced(function* <A, E, R>(
  server: McpServer.McpServer["Service"],
  stream: Stream.Stream<A, E, R>,
  encode: (element: A) => Effect.Effect<string, Schema.SchemaError>
): Effect.fn.Return<{ readonly count: number; readonly last?: A }, E, R | McpSchema.McpRequestContext> {
  const context = yield* McpSchema.McpRequestContext
  const progressToken = progressTokenOf(context)
  const summary = yield* Ref.make<{ readonly count: number; readonly last?: A }>({ count: 0 })
  yield* stream.pipe(
    Stream.zipWithIndex,
    Stream.runForEach(([value, index]) =>
      Effect.gen(function* () {
        yield* Ref.set(summary, { count: index + 1, last: value })
        if (progressToken === undefined) {
          return
        }
        const message = yield* Effect.orDie(encode(value))
        yield* server.notifications["notifications/progress"]({ progressToken, progress: index + 1, message })
      })
    )
  )
  return yield* Ref.get(summary)
})

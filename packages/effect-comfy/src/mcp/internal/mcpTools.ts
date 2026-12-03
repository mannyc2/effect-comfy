/**
 * What the MCP adapters share: the headers sent with each call, tool names,
 * and how a streaming tool reports. `RpcMcp` uses it for procedures and
 * `TemplateTools` for templates, so both behave the same to an agent.
 */
import { Array, Effect, Option, Predicate, Record, Result, Schema, Stream, String } from "effect"
import { McpSchema, type McpServer, Tool } from "effect/ai"
import { Headers, HttpServerRequest } from "effect/http"
import { clashes } from "../../internal/erasedRpc.ts"

/**
 * The parameters of a tool that takes `fields`. MCP requires a tool's input
 * schema to be an object, and a struct without fields is not one in JSON
 * Schema, so a tool that takes nothing takes `Tool.EmptyParams`.
 */
export const parametersOf = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Record.isEmptyRecord(fields) ? Tool.EmptyParams : Schema.Struct(fields)

/**
 * The tool name for a procedure tag or template name: each character other
 * than an ASCII letter or digit, `_` or `-` becomes one `_`. The `u` flag makes
 * a character outside the BMP (an emoji) one character, not two halves.
 */
export const toolName = (name: string): string => String.replace(/[^A-Za-z0-9_-]/gu, "_")(name)

/** The longest tool name MCP clients and model providers accept. */
export const MAX_TOOL_NAME = 64

/**
 * What a tool is named after: a procedure tag or a template name, and the
 * problem to report when it is empty, which names what the tool comes from.
 */
export interface Named {
  readonly name: string
  readonly ifEmpty: string
}

/**
 * What is wrong with the tool names of `names`: an empty name, a name too
 * long, or two names that become one tool. An empty name is reported once,
 * with its own problem, and not again as a clash.
 */
export const toolNameProblems = (names: ReadonlyArray<Named>): ReadonlyArray<string> => {
  const [named, empty] = Array.partition(names, ({ ifEmpty, name }) => {
    const tool = toolName(name)
    return String.isEmpty(tool) ? Result.fail(ifEmpty) : Result.succeed({ name, tool })
  })
  return [
    ...empty,
    ...Array.filterMap(named, ({ tool }) =>
      tool.length > MAX_TOOL_NAME
        ? Result.succeed(`tool name "${tool}" is longer than ${MAX_TOOL_NAME} characters`)
        : Result.failVoid
    ),
    ...clashes(
      named,
      ({ tool }) => tool,
      (earlier, later, tool) => `"${earlier.name}" and "${later.name}" would both be the tool ${tool}`
    )
  ]
}

/** The `authorization` header of the MCP request, when it came over HTTP. */
export const requestHeaders: Effect.Effect<Headers.Input> = Effect.map(
  Effect.serviceOption(HttpServerRequest.HttpServerRequest),
  (request) =>
    Option.match(
      Option.flatMap(request, (http) => Headers.get(http.headers, "authorization")),
      {
        onNone: () => ({}),
        onSome: (authorization) => ({ authorization })
      }
    )
)

/** What a streaming tool returns: how many elements arrived and the last one. */
export const streamSummary = <S extends Schema.Top>(element: S) =>
  Schema.Struct({
    count: Schema.Finite,
    last: Schema.optional(element)
  })

const decodeProgressToken = Schema.decodeUnknownOption(McpSchema.ProgressToken)

// The caller's progress token, when it sent a valid one.
const progressTokenOf = (context: McpSchema.McpRequestContext["Service"]): Option.Option<McpSchema.ProgressToken> =>
  decodeProgressToken(context.requestMetadata?.["progressToken"])

// Whether a value holds bytes anywhere, such as a preview image, which a
// progress message would carry as base64: tens of kilobytes a preview.
const holdsBytes = (value: unknown): boolean =>
  Predicate.isUint8Array(value) ||
  (Array.isArray(value)
    ? Array.some(value, (element) => holdsBytes(element))
    : Predicate.isObject(value) && Array.some(Record.values(value), (field) => holdsBytes(field)))

/**
 * Runs a stream to the end, sending each element as a progress notification
 * when the caller asked for progress, and returns the summary. The message
 * is the element as JSON, but for an element that holds bytes, which goes
 * without one. The progress is the count so far: MCP wants it to rise with
 * each notification, which a step count that restarts at each node does not.
 */
export const summarize = Effect.fnUntraced(function* <A, E, R>(
  server: McpServer.McpServer["Service"],
  stream: Stream.Stream<A, E, R>,
  encode: (element: A) => Effect.Effect<string, Schema.SchemaError>
): Effect.fn.Return<{ readonly count: number; readonly last?: A }, E, R | McpSchema.McpRequestContext> {
  const context = yield* McpSchema.McpRequestContext
  const progressToken = progressTokenOf(context)
  const notify = (value: A, progress: number) =>
    Option.match(progressToken, {
      onNone: () => Effect.void,
      onSome: (token) =>
        holdsBytes(value)
          ? server.notifications["notifications/progress"]({ progressToken: token, progress })
          : Effect.flatMap(Effect.orDie(encode(value)), (message) =>
              server.notifications["notifications/progress"]({ progressToken: token, progress, message })
            )
    })
  return yield* Stream.runFoldEffect(
    stream,
    (): { readonly count: number; readonly last?: A } => ({ count: 0 }),
    ({ count }, value) => Effect.as(notify(value, count + 1), { count: count + 1, last: value })
  )
})

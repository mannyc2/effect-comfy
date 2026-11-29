/**
 * Exposes an RPC group as MCP tools: one tool per exposed procedure.
 *
 * - Only the procedures listed in `expose` become tools, so an agent reaches a
 *   procedure only when someone adds it there.
 * - The tool name is the procedure tag with every character other than a
 *   letter, digit, `_` or `-` replaced by `_`, as MCP clients and model
 *   providers require. A name over 64 characters, two procedures with one
 *   name, or a tag missing from the group fail the layer with a
 *   `DefinitionError`.
 * - The description is the `OpenRpc.Description` annotation, and the input
 *   schema the payload schema (a procedure without a payload takes no
 *   arguments).
 * - The procedure's annotations are copied onto the tool, so annotating an RPC
 *   with `Tool.Readonly`, `Tool.Destructive`, `Tool.Idempotent` or
 *   `Tool.OpenWorld` sets the MCP hints.
 * - MCP structured output must be an object, so a success that is not one (an
 *   array, a string) comes back as `{ value }`.
 * - A declared error, or an error from the server's RPC middleware, becomes an
 *   `isError` tool result carrying the encoded error. A defect never reaches
 *   the agent: `McpServer` logs it and answers "Internal error".
 * - Every call sends headers to the RPC middleware. By default it forwards the
 *   `authorization` header of the MCP request (over HTTP), so the agent's token
 *   reaches the host's auth check; pass `headers` to choose them yourself.
 * - A streaming procedure is run to the end. Each element is sent as an MCP
 *   progress notification (when the caller asked for progress), and the tool
 *   returns `{ count, last }`: how many elements arrived and the last one.
 *
 * The tools call procedures through any flat client for the group, so an MCP
 * server can run the handlers in-process or front a remote host.
 *
 * @since 0.0.0
 */
/* oxlint-disable effecttsgo/any-unknown-in-error-context -- erased view of a group: a call fails with the procedure's declared error, which callers check against its error schema */
import { Array, Effect, Layer, Option, Predicate, Ref, Schema, SchemaAST, type Scope, Stream, String } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import { Headers, HttpServerRequest } from "effect/http"
import type { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import {
  type Call,
  callStream,
  type Codec,
  DefinitionError,
  erase,
  exposed,
  type Procedure,
  procedures
} from "./internal/erasedRpc.ts"

export {
  /**
   * @since 0.0.0
   * @category errors
   */
  DefinitionError
} from "./internal/erasedRpc.ts"

/**
 * The tool name for a procedure tag: characters other than letters, digits,
 * `_` and `-` become `_`.
 *
 * @since 0.0.0
 * @category utils
 */
export const toolName = (tag: string): string => String.replace(/[^A-Za-z0-9_-]/g, "_")(tag)

const MAX_TOOL_NAME = 64

const isObjectAst = (ast: SchemaAST.AST): boolean => {
  const encoded = SchemaAST.toEncoded(ast)
  return SchemaAST.isUnion(encoded) ? Array.every(encoded.types, isObjectAst) : SchemaAST.isObjects(encoded)
}

// The `authorization` header of the MCP request, when it came over HTTP.
const requestHeaders: Effect.Effect<Headers.Input> = Effect.map(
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

const streamSummary = (element: Codec) =>
  Schema.Struct({
    count: Schema.Finite,
    last: Schema.optional(element)
  })

const wrapsValue = (procedure: Procedure) => !procedure.stream && !isObjectAst(procedure.success.ast)

const toTool = (procedure: Procedure) =>
  Tool.make(toolName(procedure.tag), {
    ...(procedure.description === undefined ? {} : { description: procedure.description }),
    parameters: procedure.fields === undefined ? Tool.EmptyParams : procedure.payload,
    success: procedure.stream
      ? streamSummary(procedure.success)
      : wrapsValue(procedure)
        ? Schema.Struct({ value: procedure.success })
        : procedure.success,
    failure: procedure.error,
    dependencies: [McpSchema.McpRequestContext]
  }).annotateMerge(procedure.annotations)

const progressTokenOf = (context: McpSchema.McpRequestContext["Service"]): string | number | undefined => {
  const token: unknown = context.requestMetadata?.["progressToken"]
  return Predicate.isString(token) || Predicate.isNumber(token) ? token : undefined
}

// The handler's error is the procedure's declared error, checked by the
// toolkit against the tool's failure schema.
type Handler = (params: unknown) => Effect.Effect<unknown, unknown, McpSchema.McpRequestContext>

const handlerFor = (
  call: Call,
  procedure: Procedure,
  server: McpServer.McpServer["Service"],
  headers: Effect.Effect<Headers.Input>
): Handler => {
  const payloadOf = (params: unknown) => (procedure.fields === undefined ? undefined : params)
  if (!procedure.stream) {
    const wrap = wrapsValue(procedure)
    return (params) =>
      Effect.flatMap(headers, (sent) => {
        const result = call(procedure.tag, payloadOf(params), { headers: sent })
        if (Stream.isStream(result)) {
          return Effect.die("expected a unary procedure")
        }
        return wrap ? Effect.map(result, (value) => ({ value })) : result
      })
  }
  const encodeElement = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(procedure.success)))
  return Effect.fnUntraced(function* (params) {
    const context = yield* McpSchema.McpRequestContext
    const progressToken = progressTokenOf(context)
    const summary = yield* Ref.make<{ readonly count: number; readonly last?: unknown }>({ count: 0 })
    yield* callStream(call, procedure.tag, payloadOf(params), { headers: yield* headers }).pipe(
      Stream.zipWithIndex,
      Stream.runForEach(([value, index]) =>
        Effect.gen(function* () {
          yield* Ref.set(summary, { count: index + 1, last: value })
          if (progressToken === undefined) {
            return
          }
          const message = yield* Effect.orDie(encodeElement(value))
          yield* server.notifications["notifications/progress"]({ progressToken, progress: index + 1, message })
        })
      )
    )
    return yield* Ref.get(summary)
  })
}

/**
 * Registers one MCP tool per procedure in `expose`, calling them through the
 * client that `client` builds. Merge the layer into an `McpServer`'s
 * `registrations`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = <Rpcs extends Rpc.Any, E, R, RH = never>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: {
    readonly client: Effect.Effect<RpcClient.RpcClient.Flat<Rpcs, E>, never, R>
    /** The procedures that become tools. */
    readonly expose: ReadonlyArray<Rpcs["_tag"]>
    /**
     * Headers sent with every call. By default, the `authorization` header of
     * the MCP request, when it came over HTTP.
     */
    readonly headers?: Effect.Effect<Headers.Input, never, RH> | undefined
  }
): Layer.Layer<never, DefinitionError, McpServer.McpServer | Exclude<R, Scope.Scope> | RH> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const problems: Array<string> = []
      const selected = exposed(procedures(group), options.expose, problems)
      const names = new Map<string, string>()
      for (const procedure of selected) {
        const name = toolName(procedure.tag)
        const other = names.get(name)
        if (name.length > MAX_TOOL_NAME) {
          problems.push(`tool name "${name}" is longer than ${MAX_TOOL_NAME} characters`)
        } else if (other !== undefined) {
          problems.push(`"${other}" and "${procedure.tag}" would both be the tool ${name}`)
        }
        names.set(name, procedure.tag)
      }
      if (Array.isArrayNonEmpty(problems)) {
        return yield* new DefinitionError({ problems })
      }
      const headersContext = yield* Effect.context<RH>()
      const headers =
        options.headers === undefined ? requestHeaders : Effect.provideContext(options.headers, headersContext)
      const call = erase(yield* options.client)
      const server = yield* McpServer.McpServer
      const toolkit = Toolkit.make(...Array.map(selected, toTool))
      const handlers: Record<string, Handler> = {}
      for (const procedure of selected) {
        handlers[toolName(procedure.tag)] = handlerFor(call, procedure, server, headers)
      }
      return McpServer.toolkit(toolkit).pipe(Layer.provide(toolkit.toLayer(handlers)))
    })
  )

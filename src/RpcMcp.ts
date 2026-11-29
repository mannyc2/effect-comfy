/**
 * Exposes an RPC group as MCP tools: one tool per procedure.
 *
 * - The tool name is the procedure tag, its description the
 *   `OpenRpc.Description` annotation, and its input schema the payload schema
 *   (a procedure without a payload takes no arguments).
 * - The procedure's annotations are copied onto the tool, so annotating an RPC
 *   with `Tool.Readonly`, `Tool.Destructive`, `Tool.Idempotent` or
 *   `Tool.OpenWorld` sets the MCP hints.
 * - A declared error becomes an `isError` tool result carrying the encoded
 *   error.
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
import { Array, Effect, Layer, Predicate, Ref, Schema, type Scope, Stream } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import type { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import { type Call, callStream, type Codec, erase, type Procedure, procedures } from "./internal/erasedRpc.ts"

const streamSummary = (element: Codec) =>
  Schema.Struct({
    count: Schema.Finite,
    last: Schema.optional(element)
  })

const toTool = (procedure: Procedure) =>
  Tool.make(procedure.tag, {
    ...(procedure.description === undefined ? {} : { description: procedure.description }),
    parameters: procedure.fields === undefined ? Tool.EmptyParams : procedure.payload,
    success: procedure.stream ? streamSummary(procedure.success) : procedure.success,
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

const handlerFor = (call: Call, procedure: Procedure, server: McpServer.McpServer["Service"]): Handler => {
  const payloadOf = (params: unknown) => (procedure.fields === undefined ? undefined : params)
  if (!procedure.stream) {
    return (params) => {
      const result = call(procedure.tag, payloadOf(params))
      return Stream.isStream(result) ? Effect.die("expected a unary procedure") : result
    }
  }
  const encodeElement = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(procedure.success)))
  return Effect.fnUntraced(function* (params) {
    const context = yield* McpSchema.McpRequestContext
    const progressToken = progressTokenOf(context)
    const summary = yield* Ref.make<{ readonly count: number; readonly last?: unknown }>({ count: 0 })
    yield* callStream(call, procedure.tag, payloadOf(params)).pipe(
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
 * Registers one MCP tool per procedure in `group`, calling them through the
 * client that `client` builds. Merge the layer into an `McpServer`'s
 * `registrations`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = <Rpcs extends Rpc.Any, E, R>(
  group: RpcGroup.RpcGroup<Rpcs>,
  client: Effect.Effect<RpcClient.RpcClient.Flat<Rpcs, E>, never, R>
): Layer.Layer<never, never, McpServer.McpServer | Exclude<R, Scope.Scope>> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const call = erase(yield* client)
      const server = yield* McpServer.McpServer
      const all = procedures(group)
      const toolkit = Toolkit.make(...Array.map(all, toTool))
      const handlers: Record<string, Handler> = {}
      for (const procedure of all) {
        handlers[procedure.tag] = handlerFor(call, procedure, server)
      }
      return McpServer.toolkit(toolkit).pipe(Layer.provide(toolkit.toLayer(handlers)))
    })
  )

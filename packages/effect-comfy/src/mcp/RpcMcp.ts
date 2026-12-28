/**
 * Exposes an RPC group as MCP tools: one tool per exposed procedure.
 *
 * - Only the procedures listed in `expose` become tools, so an agent reaches a
 *   procedure only when someone adds it there.
 * - The tool name is the procedure tag with each character other than an
 *   ASCII letter or digit, `_` or `-` (an emoji included) replaced by one `_`,
 *   as MCP clients and model providers require. An empty name, a name over
 *   64 characters, two procedures with one name, or a tag missing from the
 *   group fail the layer with a `DefinitionError`.
 * - The description is the `OpenRpc.Description` annotation, and the input
 *   schema the payload schema (a procedure without a payload, or whose
 *   payload is an object without fields, takes no arguments). MCP takes a
 *   tool's arguments as one object, so a payload that is not an object (a
 *   string, an array) fails the layer with a `DefinitionError`. For a union of
 *   objects, the tool takes one object with the fields of them all, and a call
 *   whose fields do not go together is refused; say which do in the
 *   description.
 * - The procedure's annotations are copied onto the tool, so annotating an RPC
 *   with `Tool.Readonly`, `Tool.Destructive`, `Tool.Idempotent` or
 *   `Tool.OpenWorld` sets the MCP hints.
 * - MCP structured output must be an object, so a success that is not one (an
 *   array, a string) comes back as `{ value }`. A procedure without a success
 *   value returns no content. A unary procedure whose success is a `Uint8Array`
 *   (such as `GetImage`) returns an MCP image content block when the bytes are
 *   a PNG, JPEG, GIF or WebP image of 8 MiB at most, and otherwise a line of
 *   text with their size, their type and why they are not shown.
 * - A declared error, or an error from the server's RPC middleware, becomes an
 *   `isError` tool result carrying the encoded error. A defect never reaches
 *   the agent: `McpServer` logs it and answers "Tool execution failed due to
 *   an internal server error.".
 * - Every call sends headers to the RPC middleware via `RpcClient.withHeaders`.
 *   By default it forwards the `authorization` header of the MCP request (over
 *   HTTP), so the agent's token reaches the server's RPC middleware; pass
 *   `headers` to choose them yourself. A `ComfyHost` or `MultiHost` checks its
 *   token on the client's connection before any call, so give the host's token
 *   to the client's layer: it then stands for every call, and the agent's is
 *   not sent there.
 * - A streaming procedure is run to the end. Each element is sent as an MCP
 *   progress notification (when the caller asked for progress) whose message
 *   is the element as JSON, but for an element that holds bytes, such as a
 *   preview image, which goes without one. The tool returns `{ count, last }`:
 *   how many elements arrived and the last one.
 *
 * The tools call procedures through any flat client for the group, so an MCP
 * server can run the handlers in-process or front a remote host.
 *
 * @since 0.0.0
 */
import { Array, Effect, Layer, Predicate, Record, Result, Schema, SchemaAST, type Scope, Stream } from "effect"
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai"
import type { Headers } from "effect/http"
import { type Rpc, RpcClient, type RpcGroup } from "effect/rpc"
import {
  type Call,
  type CallError,
  callStream,
  type Codec,
  DefinitionError,
  encodedOf,
  erase,
  exposed,
  Input,
  type Procedure,
  procedures
} from "../internal/erasedRpc.ts"
import { mimeTypeOf } from "../internal/media.ts"
import { callHeaders, pictureType, streamSummary, summarize, toolName, toolNameProblems } from "./internal/mcpTools.ts"

export {
  /**
   * @since 0.0.0
   * @category errors
   */
  DefinitionError
} from "../internal/erasedRpc.ts"

export {
  /**
   * The tool name for a procedure tag: each character other than an ASCII
   * letter or digit, `_` or `-` becomes one `_`.
   *
   * @since 0.0.0
   * @category utils
   */
  toolName
} from "./internal/mcpTools.ts"

const isObjectAst = (ast: SchemaAST.AST): boolean => {
  const encoded = SchemaAST.toEncoded(ast)
  return SchemaAST.isUnion(encoded)
    ? Array.every(encoded.types, (member) => isObjectAst(member))
    : SchemaAST.isObjects(encoded)
}

// A procedure without a success value (`Schema.Void`) has no structured
// form: McpServer answers it with no content, which wrapping would turn into
// `{ value: null }`.
const hasNoValue = (ast: SchemaAST.AST): boolean => {
  const encoded = SchemaAST.toEncoded(ast)
  return SchemaAST.isVoid(encoded) || SchemaAST.isUndefined(encoded)
}

const isBinaryAst = (ast: SchemaAST.AST): boolean => {
  const typeAst = SchemaAST.toType(ast)
  if (!SchemaAST.isDeclaration(typeAst)) {
    return false
  }
  const rep = typeAst.annotations?.["representation"]
  return Predicate.isObject(rep) && Predicate.hasProperty(rep, "id") && rep.id === "effect/schema/Uint8Array"
}

// What a tool that answers with bytes, which `toTool` wraps as `{ value }`, shows of them.
const binaryContent = (answer: unknown): McpSchema.CallToolResult["content"] => {
  if (!Predicate.hasProperty(answer, "value") || !Predicate.isUint8Array(answer.value)) {
    return []
  }
  const { value } = answer
  return [
    Result.match(pictureType(value), {
      onFailure: (why) =>
        McpSchema.TextContent.make({
          type: "text",
          text: `Binary payload (${value.length} bytes, ${mimeTypeOf(value)}): ${why}`
        }),
      onSuccess: (mimeType) => McpSchema.ImageContent.make({ type: "image", data: value, mimeType })
    })
  ]
}

// Whether a procedure that is not a stream answers with something else than an object.
const wrapsValue = ({ success }: Procedure) => !isObjectAst(success.ast) && !hasNoValue(success.ast)

// MCP takes a tool's arguments as one object. The JSON Schema of an object
// without fields (`Schema.Struct({})` takes any value but null) is not one, so
// such a tool takes `Tool.EmptyParams`.
const takesArguments = (procedure: Procedure): boolean =>
  Input.$match(procedure.input, {
    None: () => false,
    Object: ({ fields, otherKeys }) => Array.isReadonlyArrayNonEmpty(fields) || otherKeys,
    Value: () => true
  })

// MCP wants an object at the root of a tool's input schema, and some model
// providers refuse a tool with `anyOf` there. So a union of objects is taken as
// one object with the fields of them all, then decoded as the payload, which
// refuses fields that do not go together.
const parametersOf = ({ input, payload }: Procedure): Codec =>
  Input.$is("Object")(input) && SchemaAST.isUnion(encodedOf(payload.ast))
    ? Schema.Struct(
        Record.fromEntries(
          Array.map(input.fields, ({ name, optional, schema }) => [
            name,
            optional ? Schema.optionalKey(schema) : schema
          ])
        )
      ).pipe(Schema.decodeTo(payload))
    : payload

//
// `Strict` refuses an argument the procedure does not have, by its name. Left
// out in silence, a misspelled one would have the call do something else and
// report a success.
const toTool = (procedure: Procedure) =>
  Tool.make(toolName(procedure.tag), {
    ...(procedure.description === undefined ? {} : { description: procedure.description }),
    parameters: takesArguments(procedure) ? parametersOf(procedure) : Tool.EmptyParams,
    success: procedure.stream
      ? streamSummary(procedure.success)
      : wrapsValue(procedure)
        ? Schema.Struct({ value: procedure.success })
        : procedure.success,
    failure: procedure.error,
    // In "error" mode, McpServer sends an error's message alone when it has
    // one, which leaves out what the agent needs to act on it: ComfyUI's node
    // errors, the node that raised, the status and body of a refused request.
    failureMode: "return",
    dependencies: [McpSchema.McpRequestContext]
  })
    .annotate(Tool.Strict, true)
    .annotateMerge(procedure.annotations)

// The handler's error is what the client's call can fail with: the
// procedure's errors, checked by the toolkit against the tool's failure
// schema, and the client's own (`E`).
type Handler<E> = (params: unknown) => Effect.Effect<unknown, E, McpSchema.McpRequestContext>

const handlerFor = <E>(
  call: Call<E>,
  procedure: Procedure,
  server: McpServer.McpServer["Service"],
  headers: Effect.Effect<Headers.Input>
): Handler<E> => {
  // A tool without inputs is given `{}`, which a procedure without a payload does not take.
  const payloadOf = (params: unknown) => (Input.$is("None")(procedure.input) ? undefined : params)
  if (!procedure.stream) {
    const wrap = wrapsValue(procedure)
    return (params) =>
      Effect.flatMap(headers, (sent) => {
        const result = call(procedure.tag, payloadOf(params))
        if (Stream.isStream(result)) {
          return Effect.die("expected a unary procedure")
        }
        const withAuth = RpcClient.withHeaders(result, sent)
        return wrap ? Effect.map(withAuth, (value) => ({ value })) : withAuth
      })
  }
  const encodeElement = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(procedure.success)))
  return (params) =>
    Effect.flatMap(headers, (sent) =>
      summarize(server, callStream(call, procedure.tag, payloadOf(params), sent), (element) => encodeElement(element))
    )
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
      const { selected, problems: unknown } = exposed(procedures(group), options.expose)
      const problems = [
        ...unknown,
        ...toolNameProblems(
          Array.map(selected, (procedure) => ({
            name: procedure.tag,
            ifEmpty: "a procedure's tag is empty, and its tool is named after its tag"
          }))
        ),
        ...Array.filterMap(selected, (procedure) =>
          Input.$is("Value")(procedure.input)
            ? Result.succeed(
                `"${procedure.tag}" takes a payload that is not an object, and an MCP tool takes its arguments as one`
              )
            : Result.failVoid
        )
      ]
      if (Array.isArrayNonEmpty(problems)) {
        return yield* new DefinitionError({ problems })
      }
      const headers = yield* callHeaders(options.headers)
      const call = erase(yield* options.client)
      const server = yield* McpServer.McpServer
      const toolkit = Toolkit.make(...Array.map(selected, (procedure) => toTool(procedure)))
      const handlers: Record<string, Handler<CallError<Rpcs> | E>> = Record.fromEntries(
        Array.map(selected, (procedure) => [toolName(procedure.tag), handlerFor(call, procedure, server, headers)])
      )
      const binary = Array.filter(selected, ({ stream, success }) => !stream && isBinaryAst(success.ast))
      const content = Record.fromEntries(Array.map(binary, ({ tag }) => [toolName(tag), binaryContent] as const))
      return McpServer.toolkit(toolkit, { content }).pipe(Layer.provide(toolkit.toLayer(handlers)))
    })
  )

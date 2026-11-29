/**
 * An untyped view of an RPC group and its client, for adapters (CLI, MCP)
 * that walk every procedure at runtime. The typed API stays on the public
 * side; adapters re-check everything they read with `Schema`.
 */
/* oxlint-disable effecttsgo/any-unknown-in-error-context -- erased view of a group: a call fails with the procedure's declared error, which callers check against its error schema */
import { Array, Context, type Effect, Predicate, Record, Schema, SchemaAST, Stream } from "effect"
import type { Headers } from "effect/http"
import { OpenRpc, type Rpc, type RpcClient, type RpcGroup, RpcSchema } from "effect/rpc"

/**
 * An adapter was built from names it cannot use: a procedure that is not in
 * the group, a flag the CLI reserves, two flags or commands with one name, or
 * an MCP tool name that is too long or taken twice.
 */
export class DefinitionError extends Schema.TaggedError<DefinitionError, { readonly brand: unique symbol }>()(
  "DefinitionError",
  { problems: Schema.Array(Schema.String) }
) {
  override get message(): string {
    return Array.join(this.problems, "; ")
  }
}

/**
 * A schema as the adapters use it, rebuilt from the procedure's AST. Adapters
 * support procedures whose schemas need no services to encode or decode,
 * which covers plain data schemas.
 */
export type Codec = Schema.Codec<unknown, unknown>

const codec = (ast: SchemaAST.AST): Codec => Schema.make<Codec>(ast)

/** A payload field. */
export interface Field {
  readonly name: string
  readonly schema: Codec
  readonly optional: boolean
}

/** A procedure as the adapters see it. */
export interface Procedure {
  readonly tag: string
  readonly description: string | undefined
  readonly annotations: Context.Context<never>
  /** `undefined` when the procedure takes no payload. */
  readonly fields: ReadonlyArray<Field> | undefined
  readonly payload: Codec
  /** For a streaming procedure, the schema of one element. */
  readonly success: Codec
  readonly error: Codec
  readonly stream: boolean
}

/**
 * A client call with the types erased. Its error is `unknown` on purpose: the
 * adapters check it against the procedure's error schema at runtime.
 */
export type Call = (
  tag: string,
  payload: unknown,
  options?: CallOptions
) => Effect.Effect<unknown, unknown> | Stream.Stream<unknown, unknown>

/** Options for one call; the headers reach the server's RPC middleware. */
export interface CallOptions {
  readonly headers?: Headers.Input | undefined
}

const isRpcWithProps = (u: unknown): u is Rpc.AnyWithProps =>
  Predicate.hasProperty(u, "payloadSchema") &&
  Predicate.hasProperty(u, "successSchema") &&
  Predicate.hasProperty(u, "errorSchema") &&
  Predicate.hasProperty(u, "middlewares")

const fieldsOf = (ast: SchemaAST.AST): ReadonlyArray<Field> | undefined => {
  if (SchemaAST.isVoid(ast)) {
    return undefined
  }
  if (!SchemaAST.isObjects(ast)) {
    return []
  }
  const fields: Array<Field> = []
  for (const property of ast.propertySignatures) {
    if (Predicate.isString(property.name)) {
      fields.push({ name: property.name, schema: codec(property.type), optional: SchemaAST.isOptional(property.type) })
    }
  }
  return fields
}

/** Lists the procedures of a group with their schemas. */
export const procedures = <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>): ReadonlyArray<Procedure> => {
  const out: Array<Procedure> = []
  for (const [tag, rpc] of group.requests) {
    if (!isRpcWithProps(rpc)) {
      continue
    }
    const streamed = RpcSchema.isStreamSchema(rpc.successSchema) ? rpc.successSchema : undefined
    // Every way a call can fail, as `Rpc.exitSchema` decodes it: the declared
    // error, the stream's error and each middleware's error.
    const errors = [
      rpc.errorSchema,
      ...(streamed === undefined ? [] : [streamed.error]),
      ...Array.map(Array.fromIterable(rpc.middlewares), (middleware) => middleware.error)
    ]
    out.push({
      tag,
      description: Context.getOrUndefined(rpc.annotations, OpenRpc.Description),
      annotations: rpc.annotations,
      fields: fieldsOf(rpc.payloadSchema.ast),
      payload: codec(rpc.payloadSchema.ast),
      success: codec(streamed === undefined ? rpc.successSchema.ast : streamed.success.ast),
      error: codec(Schema.Union(errors).ast),
      stream: streamed !== undefined
    })
  }
  return out
}

/** Erases a flat client's types. Safe because every caller passes a tag and payload from the same group. */
export const erase = <Rpcs extends Rpc.Any, E>(client: RpcClient.RpcClient.Flat<Rpcs, E>): Call =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the flat client is called with tags and payloads taken from the same group
  client as unknown as Call

/**
 * The procedures named in `expose`, in group order, and a problem for each
 * name the group does not have.
 */
export const exposed = (
  all: ReadonlyArray<Procedure>,
  expose: ReadonlyArray<string>
): { readonly selected: ReadonlyArray<Procedure>; readonly problems: ReadonlyArray<string> } => ({
  selected: Array.filter(all, (procedure) => Array.contains(expose, procedure.tag)),
  problems: Array.map(
    Array.difference(
      expose,
      Array.map(all, (procedure) => procedure.tag)
    ),
    (tag) => `"${tag}" is not a procedure of the group`
  )
})

/**
 * A problem for each item that would take the same name as an item before
 * it, naming the two, as `describe` words it.
 */
export const clashes = <A>(
  items: ReadonlyArray<A>,
  nameOf: (item: A) => string,
  describe: (earlier: A, later: A, name: string) => string
): ReadonlyArray<string> =>
  Array.flatMap(Record.toEntries(Array.groupBy(items, nameOf)), ([name, group]) =>
    Array.map(Array.zip(group, Array.drop(group, 1)), ([earlier, later]) => describe(earlier, later, name))
  )

/** Runs a call as a stream: a unary procedure yields one element. */
export const callStream = (
  call: Call,
  tag: string,
  payload: unknown,
  options?: CallOptions
): Stream.Stream<unknown, unknown> => {
  const result = call(tag, payload, options)
  return Stream.isStream(result) ? result : Stream.fromEffect(result)
}

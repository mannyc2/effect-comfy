/**
 * An untyped view of an RPC group and its client, for adapters (CLI, MCP)
 * that walk every procedure at runtime. The typed API stays on the public
 * side; adapters re-check everything they read with `Schema`.
 */
import { Array, Context, Data, Effect, Option, Predicate, Record, Result, Schema, SchemaAST, Stream } from "effect"
import { Headers } from "effect/http"
import { OpenRpc, Rpc, RpcClient, type RpcGroup, RpcSchema } from "effect/rpc"

/**
 * An adapter was built from names it cannot use: a procedure that is not in
 * the group, an empty command or flag name, a flag the CLI reserves, two flags
 * or commands with one name, or an MCP tool name that is empty, too long or
 * taken twice; or an MCP tool was asked for a procedure whose payload is not
 * an object.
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

/** A payload field, as its encoded form has it. */
export interface Field {
  readonly name: string
  readonly schema: Codec
  readonly optional: boolean
}

/**
 * What a procedure takes, read from its payload's encoded form, which is what
 * a caller writes: so a `Schema.Class` payload is an object with its fields,
 * as a `Schema.Struct` is.
 */
export type Input = Data.TaggedEnum<{
  /** No payload. */
  None: {}
  /**
   * An object: its named fields, and whether it takes other keys too, as a
   * record does. A union of objects is one with the fields of them all, of
   * which only the payload's own schema says which go together.
   */
  Object: { readonly fields: ReadonlyArray<Field>; readonly otherKeys: boolean }
  /** A value that is not an object: a string, an array, a union with either. */
  Value: {}
}>

export const Input = Data.taggedEnum<Input>()

/** A procedure as the adapters see it. */
export interface Procedure {
  readonly tag: string
  readonly description: string | undefined
  readonly annotations: Context.Context<never>
  readonly input: Input
  readonly payload: Codec
  /** For a streaming procedure, the schema of one element. */
  readonly success: Codec
  readonly error: Codec
  readonly stream: boolean
}

/**
 * The options a caller may pass to a flat client call. `mapFlatClientErrors`
 * passes them on, except that it builds the queue for `asQueue` itself, from
 * the mapped stream. The adapters never pass them: their outgoing headers go
 * through `RpcClient.CurrentHeaders`.
 */
export interface CallOptions {
  readonly asQueue?: boolean | undefined
  readonly streamBufferSize?: number | undefined
  readonly headers?: Headers.Input | undefined
  readonly context?: Context.Context<never> | undefined
  readonly discard?: boolean | undefined
}

/**
 * Every error a flat client call of a procedure in `Rpcs` can fail with: its
 * declared error, its stream's error, its middleware's errors and what that
 * middleware adds on the client (`~ClientError`), as `RpcClient` types a call.
 * It takes each procedure on its own: `Rpc.ErrorExit` of a union sees the
 * stream errors only when every procedure in it streams.
 */
export type CallError<Rpcs extends Rpc.Any> =
  Rpcs extends Rpc.Rpc<infer _Tag, infer _Payload, infer _Success, infer _Error, infer _Middleware, infer _Requires>
    ? Rpc.ErrorExit<Rpcs> | _Middleware["~ClientError"]
    : never

/**
 * A client call with procedure tags and payloads erased, keeping the error
 * channel `E` of the underlying flat client. The adapters send outgoing
 * headers through `RpcClient.CurrentHeaders` (`RpcClient.withHeaders`).
 */
export type Call<E> = (
  tag: string,
  payload: unknown,
  options?: CallOptions
) => Effect.Effect<unknown, E> | Stream.Stream<unknown, E>

/** The encoded form of a schema, through any `Schema.suspend` at its root. */
export const encodedOf = (ast: SchemaAST.AST): SchemaAST.AST => {
  const encoded = SchemaAST.toEncoded(ast)
  return SchemaAST.isSuspend(encoded) ? encodedOf(encoded.thunk()) : encoded
}

const fieldsOf = (object: SchemaAST.Objects): ReadonlyArray<Field> =>
  Array.filterMap(object.propertySignatures, ({ name, type }) =>
    Predicate.isString(name)
      ? Result.succeed({ name, schema: codec(type), optional: SchemaAST.isOptional(type) })
      : Result.failVoid
  )

const takesOtherKeys = (object: SchemaAST.Objects): boolean => Array.isReadonlyArrayNonEmpty(object.indexSignatures)

// The objects a union is of, when each has only named fields.
const membersOf = (union: SchemaAST.Union): Option.Option<ReadonlyArray<SchemaAST.Objects>> =>
  Option.map(
    Option.all(
      Array.map(union.types, (type) => {
        const member = encodedOf(type)
        return SchemaAST.isUnion(member)
          ? membersOf(member)
          : SchemaAST.isObjects(member) && !takesOtherKeys(member)
            ? Option.some([member])
            : Option.none()
      })
    ),
    (members) => Array.flatten(members)
  )

const takesNoValue = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isNever(ast) ||
  SchemaAST.isUndefined(ast) ||
  (SchemaAST.isUnion(ast) && Array.every(ast.types, (member) => takesNoValue(member)))

// The fields of every member under one name each. A field that takes no value
// only says that its member goes without a field of another.
const mergedFields = (members: ReadonlyArray<SchemaAST.Objects>): ReadonlyArray<Field> => {
  const fields = Array.filter(
    Array.flatMap(members, (member) => fieldsOf(member)),
    ({ schema }) => !takesNoValue(schema.ast)
  )
  return Array.map(Record.toEntries(Array.groupBy(fields, ({ name }) => name)), ([name, same]) => ({
    name,
    schema: same.length === 1 ? same[0].schema : Schema.Union(Array.map(same, ({ schema }) => schema)),
    optional: same.length < members.length || Array.some(same, ({ optional }) => optional)
  }))
}

const inputOf = (payload: SchemaAST.AST): Input => {
  const encoded = encodedOf(payload)
  if (SchemaAST.isVoid(encoded) || SchemaAST.isUndefined(encoded)) {
    return Input.None()
  }
  if (SchemaAST.isObjects(encoded)) {
    return Input.Object({ fields: fieldsOf(encoded), otherKeys: takesOtherKeys(encoded) })
  }
  return Option.match(SchemaAST.isUnion(encoded) ? membersOf(encoded) : Option.none(), {
    onNone: () => Input.Value(),
    onSome: (members) => Input.Object({ fields: mergedFields(members), otherKeys: false })
  })
}

/** Lists the procedures of a group with their schemas. */
export const procedures = <Rpcs extends Rpc.Any>(group: RpcGroup.RpcGroup<Rpcs>): ReadonlyArray<Procedure> =>
  Array.filterMap(Array.fromIterable(group.requests), ([tag, rpc]) => {
    if (!Rpc.isRpc(rpc)) {
      return Result.failVoid
    }
    const streamed = RpcSchema.isStreamSchema(rpc.successSchema) ? rpc.successSchema : undefined
    return Result.succeed({
      tag,
      description: Context.getOrUndefined(rpc.annotations, OpenRpc.Description),
      annotations: rpc.annotations,
      input: inputOf(rpc.payloadSchema.ast),
      payload: codec(rpc.payloadSchema.ast),
      success: codec(streamed === undefined ? rpc.successSchema.ast : streamed.success.ast),
      // Every way a call can fail: the declared error, the stream's error and each middleware's error.
      error: codec(Rpc.exitSchema(rpc).error.ast),
      stream: streamed !== undefined
    })
  })

type WithoutPayload<Rpcs extends Rpc.Any> = Rpcs extends Rpc.Any
  ? undefined extends Rpc.PayloadConstructor<Rpcs>
    ? Rpcs["_tag"]
    : never
  : never

/**
 * Effect's flat client, whose procedures without a payload can also be called
 * by name alone: `comfy("GetQueue")`. Any flat client of the group is one,
 * since a missing payload arrives as `undefined`, which is what they take.
 */
export interface Client<Rpcs extends Rpc.Any, E = never> extends RpcClient.RpcClient.Flat<Rpcs, E> {
  // Effect's signature takes two type arguments. With one here,
  // `typeof comfy<"ListAssets">` would pick this signature, which only the tags
  // without a payload fit.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- `_Two` keeps `comfy<Tag>` meaning Effect's signature
  <const Tag extends WithoutPayload<Rpcs>, _Two>(
    tag: Tag,
    payload?: undefined
  ): RpcClient.RpcClient.Result<Rpc.ExtractTag<Rpcs, Tag>, E, false, false>
}

/** Erases a flat client's procedure tags and payloads while preserving its error union. */
export const erase = <Rpcs extends Rpc.Any, E>(client: RpcClient.RpcClient.Flat<Rpcs, E>): Call<CallError<Rpcs> | E> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the flat client is called with tags and payloads taken from the same group
  client as unknown as Call<CallError<Rpcs> | E>

/**
 * The flat client of `Rpcs` whose every procedure is called through `call`,
 * the reverse of `erase`. A stream asked for as a queue is one `call` gives
 * as a stream, put in a queue here.
 */
export const flatClient = <Rpcs extends Rpc.Any, E = never>(
  call: Call<CallError<Rpcs> | E>
): RpcClient.RpcClient.Flat<Rpcs, E> => {
  const client = (tag: string, payload: unknown, options?: CallOptions) => {
    if (options?.asQueue !== true) {
      return call(tag, payload, options)
    }
    // The caller reads the queue built below, so the stream feeding it
    // buffers one element: a second buffer of `streamBufferSize` would pull
    // about twice what a direct client pulls.
    const result = call(tag, payload, { ...options, asQueue: false, streamBufferSize: 1 })
    // 16 is RpcClient's own default buffer for a stream. The queue's capacity
    // also caps how many elements one `Queue.takeN` gives.
    return Stream.isStream(result) ? Stream.toQueue(result, { capacity: options.streamBufferSize ?? 16 }) : result
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `call` answers each of the group's procedures with what its schemas declare, or with another client's answer to it
  return client as unknown as RpcClient.RpcClient.Flat<Rpcs, E>
}

/** A handler for each procedure in `Rpcs`, needing no service, as `RpcGroup.toLayer` takes them. */
export type Handlers<Rpcs extends Rpc.Any> = {
  readonly [Current in Rpcs as Current["_tag"]]: Rpc.ToHandlerFn<Current, never>
}

/**
 * Handlers for `group` that answer every call with `client`'s answer to it,
 * passing on the headers the call came with, but for those `replaced` has. One
 * given as `undefined` replaces nothing.
 */
export const replacing = <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  client: RpcClient.RpcClient.Flat<Rpcs>,
  replaced: Partial<Handlers<Rpcs>>
): Handlers<Rpcs> => {
  const call = erase(client)
  const handlers = Record.fromEntries(
    Array.map(Array.fromIterable(group.requests.keys()), (tag) => [
      tag,
      Option.getOrElse(
        Option.filter(Record.get<string, unknown>(replaced, tag), (handler) => Predicate.isNotUndefined(handler)),
        () =>
          (payload: unknown, { headers }: { readonly headers: Headers.Headers }) =>
            call(tag, payload, { headers })
      )
    ])
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each handler is the caller's own for its procedure, or calls that procedure on a client of the same group
  return handlers as unknown as Handlers<Rpcs>
}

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

/** Merges `headers` into `RpcClient.CurrentHeaders` for every outgoing request in `stream`. */
export const withStreamHeaders = <A, E, R>(
  stream: Stream.Stream<A, E, R>,
  headers: Headers.Input
): Stream.Stream<A, E, R> =>
  Stream.unwrap(
    Effect.map(Effect.service(RpcClient.CurrentHeaders), (existing) =>
      Stream.provideService(stream, RpcClient.CurrentHeaders, Headers.merge(existing, Headers.fromInput(headers)))
    )
  )

/** Runs a call as a stream: a unary procedure yields one element. */
export const callStream = <E>(
  call: Call<E>,
  tag: string,
  payload: unknown,
  headers?: Headers.Input
): Stream.Stream<unknown, E> => {
  const result = call(tag, payload)
  const stream = Stream.isStream(result) ? result : Stream.fromEffect(result)
  return headers === undefined ? stream : withStreamHeaders(stream, headers)
}

import { assert, expectTypeOf, layer } from "@effect/vitest"
import { Effect, Queue, Schema, Stream } from "effect"
import { Rpc, RpcGroup, RpcMiddleware, RpcTest } from "effect/rpc"
import type { CallError } from "../../src/internal/erasedRpc.ts"
import { type ForwardsAll, type IncompatibleProcedures, mapFlatClientErrors } from "../../src/internal/remoteClient.ts"

class UnaryBoom extends Schema.TaggedError<UnaryBoom, { readonly brand: unique symbol }>()("UnaryBoom", {}) {}
class StreamBoom extends Schema.TaggedError<StreamBoom, { readonly brand: unique symbol }>()("StreamBoom", {}) {}
class Mapped extends Schema.TaggedError<Mapped, { readonly brand: unique symbol }>()("Mapped", {
  from: Schema.String
}) {}

// Only the stream procedure declares `StreamBoom`, so `Rpc.ErrorExit` of the
// group, which does not distribute over its procedures, leaves it out.
const Source = RpcGroup.make(
  Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String, error: UnaryBoom }),
  Rpc.make("Streamed", { success: Schema.Finite, error: StreamBoom, stream: true }),
  Rpc.make("Counted", { success: Schema.Finite, stream: true })
)
const Target = RpcGroup.make(
  Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String, error: Mapped }),
  Rpc.make("Streamed", { success: Schema.Finite, error: Mapped, stream: true }),
  Rpc.make("Counted", { success: Schema.Finite, stream: true })
)

type SourceRpcs = RpcGroup.Rpcs<typeof Source>
type RpcsOf<Group> = Group extends RpcGroup.RpcGroup<infer Rpcs> ? Rpcs : never

// One-procedure groups for the compatibility checks.
const unary = <Payload extends Schema.Top, Success extends Schema.Top>(payload: Payload, success: Success) =>
  RpcGroup.make(Rpc.make("Unary", { payload: { n: payload }, success }))
const streamed = <Element extends Schema.Top>(success: Element) =>
  RpcGroup.make(Rpc.make("Streamed", { success, stream: true }))

const SourceHandlers = Source.toLayer({
  Unary: ({ n }) => (n > 0 ? Effect.succeed(`${n}`) : Effect.fail(new UnaryBoom())),
  Streamed: () => Stream.concat(Stream.make(1), Stream.fail(new StreamBoom())),
  Counted: () => Stream.make(1, 2, 3, 4, 5)
})

const mappedClient = Effect.map(RpcTest.makeClient(Source, { flatten: true }), (client) =>
  mapFlatClientErrors<SourceRpcs, never, RpcsOf<typeof Target>>(client, ({ _tag: from }) =>
    Effect.fail(new Mapped({ from }))
  )
)

layer(SourceHandlers)("mapFlatClientErrors", (it) => {
  it.effect("passes a unary success through and maps its failure", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      assert.strictEqual(yield* client("Unary", { n: 1 }), "1")
      assert.deepStrictEqual(yield* Effect.flip(client("Unary", { n: 0 })), new Mapped({ from: "UnaryBoom" }))
    }).pipe(Effect.scoped)
  )

  it.effect("maps a failure inside a stream", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      const error = yield* Effect.flip(Stream.runCollect(client("Streamed", undefined)))
      assert.deepStrictEqual(error, new Mapped({ from: "StreamBoom" }))
    }).pipe(Effect.scoped)
  )

  it.effect("maps a failure in a queue-backed stream", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      const queue = yield* client("Streamed", undefined, { asQueue: true })
      assert.strictEqual(yield* Queue.take(queue), 1)
      assert.deepStrictEqual(yield* Effect.flip(Queue.take(queue)), new Mapped({ from: "StreamBoom" }))
    }).pipe(Effect.scoped)
  )

  it.effect("gives a queue's elements in batches, as a direct client's queue does", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      const queue = yield* client("Counted", undefined, { asQueue: true, streamBufferSize: 8 })
      assert.deepStrictEqual(yield* Queue.takeN(queue, 5), [1, 2, 3, 4, 5])
    }).pipe(Effect.scoped)
  )

  it.effect("gives the mapper every error a call can fail with", () =>
    Effect.sync(() => {
      class ClientSide extends Schema.TaggedError<ClientSide, { readonly brand: unique symbol }>()("ClientSide", {}) {}
      class Guard extends RpcMiddleware.Service<Guard, { clientError: ClientSide }>()("Guard") {}
      const Guarded = RpcGroup.make(Rpc.make("Ping")).middleware(Guard)

      expectTypeOf<CallError<SourceRpcs>>().toEqualTypeOf<UnaryBoom | StreamBoom>()
      expectTypeOf<Rpc.ErrorExit<SourceRpcs>>().toEqualTypeOf<UnaryBoom>()
      expectTypeOf<CallError<RpcsOf<typeof Guarded>>>().toEqualTypeOf<ClientSide>()
    })
  )

  it.effect("accepts only target groups whose procedures forward to the source", () =>
    Effect.sync(() => {
      // A call made with the target's payload must be one the source takes.
      const NarrowerPayload = unary(Schema.Literals([1, 2]), Schema.String)
      const WiderPayload = unary(Schema.Union([Schema.Finite, Schema.String]), Schema.String)
      // The source's result must read as the target's.
      const WiderSuccess = unary(Schema.Finite, Schema.Union([Schema.String, Schema.Finite]))
      const NarrowerSuccess = unary(Schema.Finite, Schema.Literal("1"))
      const WiderElement = streamed(Schema.Union([Schema.Finite, Schema.String]))
      const NarrowerElement = streamed(Schema.Literal(1))
      // A unary call cannot be answered by a stream, nor a stream by one result.
      const BecameStream = RpcGroup.make(
        Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String, stream: true })
      )
      const BecameUnary = RpcGroup.make(Rpc.make("Streamed", { success: Schema.Finite }))
      const Missing = RpcGroup.make(Rpc.make("Other", { success: Schema.String }))
      const OneWrong = RpcGroup.make(
        Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String }),
        Rpc.make("Streamed", { success: Schema.String, stream: true })
      )

      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof Target>>>().toBeNever()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof NarrowerPayload>>>().toBeNever()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof WiderSuccess>>>().toBeNever()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof WiderElement>>>().toBeNever()

      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof WiderPayload>>>().toEqualTypeOf<"Unary">()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof NarrowerSuccess>>>().toEqualTypeOf<"Unary">()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof NarrowerElement>>>().toEqualTypeOf<"Streamed">()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof BecameStream>>>().toEqualTypeOf<"Unary">()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof BecameUnary>>>().toEqualTypeOf<"Streamed">()
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof Missing>>>().toEqualTypeOf<"Other">()
      // One incompatible procedure among compatible ones still rejects the group.
      expectTypeOf<IncompatibleProcedures<SourceRpcs, RpcsOf<typeof OneWrong>>>().toEqualTypeOf<"Streamed">()

      // A call's type asks for the services of the target's schemas, so the
      // target must declare every one the source's need.
      interface Encoder {
        readonly encoder: unique symbol
      }
      type Plain = RpcsOf<ReturnType<typeof unary<Schema.Codec<number>, typeof Schema.String>>>
      type NeedsEncoder = RpcsOf<
        ReturnType<typeof unary<Schema.Codec<number, number, never, Encoder>, typeof Schema.String>>
      >
      expectTypeOf<IncompatibleProcedures<NeedsEncoder, Plain>>().toEqualTypeOf<"Unary">()
      expectTypeOf<IncompatibleProcedures<NeedsEncoder, NeedsEncoder>>().toBeNever()
      expectTypeOf<IncompatibleProcedures<Plain, NeedsEncoder>>().toBeNever()

      // So a mapper for a target that does not forward fails to compile, naming the procedure.
      expectTypeOf<ForwardsAll<SourceRpcs, RpcsOf<typeof Target>>>().toBeUnknown()
      expectTypeOf<ForwardsAll<SourceRpcs, RpcsOf<typeof OneWrong>>>().toEqualTypeOf<{
        readonly "target procedures that do not forward to the client": "Streamed"
      }>()
      type MapperFor<TargetRpcs extends Rpc.Any> = Parameters<
        typeof mapFlatClientErrors<SourceRpcs, never, TargetRpcs>
      >[1]
      expectTypeOf<() => Effect.Effect<never>>().toExtend<MapperFor<RpcsOf<typeof Target>>>()
      expectTypeOf<() => Effect.Effect<never>>().not.toExtend<MapperFor<RpcsOf<typeof OneWrong>>>()
    })
  )
})

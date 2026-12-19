import { assert, expectTypeOf, layer } from "@effect/vitest"
import { Effect, Queue, Schema, Stream } from "effect"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { type CompatibleProcedures, mapFlatClientErrors } from "../../src/internal/remoteClient.ts"

class Boom extends Schema.TaggedError<Boom, { readonly brand: unique symbol }>()("Boom", {}) {}
class Mapped extends Schema.TaggedError<Mapped, { readonly brand: unique symbol }>()("Mapped", {
  from: Schema.String
}) {}

const Source = RpcGroup.make(
  Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String, error: Boom }),
  Rpc.make("Streamed", { success: Schema.Finite, error: Boom, stream: true })
)
const Target = RpcGroup.make(
  Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String, error: Mapped }),
  Rpc.make("Streamed", { success: Schema.Finite, error: Mapped, stream: true })
)

type SourceRpcs = RpcGroup.Rpcs<typeof Source>

const SourceHandlers = Source.toLayer({
  Unary: ({ n }) => (n > 0 ? Effect.succeed(`${n}`) : Effect.fail(new Boom())),
  Streamed: () => Stream.concat(Stream.make(1), Stream.fail(new Boom()))
})

const mappedClient = Effect.map(RpcTest.makeClient(Source, { flatten: true }), (client) =>
  mapFlatClientErrors<SourceRpcs, never, RpcGroup.Rpcs<typeof Target>>(client, ({ _tag: from }) =>
    Effect.fail(new Mapped({ from }))
  )
)

layer(SourceHandlers)("mapFlatClientErrors", (it) => {
  it.effect("passes a unary success through and maps its failure", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      assert.strictEqual(yield* client("Unary", { n: 1 }), "1")
      assert.deepStrictEqual(yield* Effect.flip(client("Unary", { n: 0 })), new Mapped({ from: "Boom" }))
    }).pipe(Effect.scoped)
  )

  // A stream procedure declares its error on the stream, so `Rpc.Error` of it
  // is `never`: the mapper has to be typed with `Rpc.ErrorExit` to see it.
  it.effect("maps a failure inside a stream", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      const error = yield* Effect.flip(Stream.runCollect(client("Streamed", undefined)))
      assert.deepStrictEqual(error, new Mapped({ from: "Boom" }))
    }).pipe(Effect.scoped)
  )

  it.effect("maps a failure in a queue-backed stream", () =>
    Effect.gen(function* () {
      const client = yield* mappedClient
      const queue = yield* client("Streamed", undefined, { asQueue: true })
      assert.strictEqual(yield* Queue.take(queue), 1)
      assert.deepStrictEqual(yield* Effect.flip(Queue.take(queue)), new Mapped({ from: "Boom" }))
    }).pipe(Effect.scoped)
  )

  it.effect("accepts only target groups whose procedures forward to the source", () =>
    Effect.sync(() => {
      const WiderSuccess = RpcGroup.make(
        Rpc.make("Unary", {
          payload: { n: Schema.Finite },
          success: Schema.Union([Schema.String, Schema.Finite])
        })
      )
      const WrongPayload = RpcGroup.make(Rpc.make("Unary", { payload: { n: Schema.String }, success: Schema.String }))
      const WrongSuccess = RpcGroup.make(Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.Finite }))
      const BecameStream = RpcGroup.make(
        Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String, stream: true })
      )
      const Missing = RpcGroup.make(Rpc.make("Other", { success: Schema.String }))
      const OneWrong = RpcGroup.make(
        Rpc.make("Unary", { payload: { n: Schema.Finite }, success: Schema.String }),
        Rpc.make("Streamed", { success: Schema.String, stream: true })
      )
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof Target>>>().toEqualTypeOf<
        RpcGroup.Rpcs<typeof Target>
      >()
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof WiderSuccess>>>().toEqualTypeOf<
        RpcGroup.Rpcs<typeof WiderSuccess>
      >()
      // One incompatible procedure among compatible ones still rejects the group.
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof OneWrong>>>().toBeNever()
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof WrongPayload>>>().toBeNever()
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof WrongSuccess>>>().toBeNever()
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof BecameStream>>>().toBeNever()
      expectTypeOf<CompatibleProcedures<SourceRpcs, RpcGroup.Rpcs<typeof Missing>>>().toBeNever()
    })
  )
})

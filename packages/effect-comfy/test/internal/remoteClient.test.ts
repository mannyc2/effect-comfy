import { assert, expectTypeOf, layer } from "@effect/vitest"
import { Context, Effect, Fiber, Layer, MutableRef, Queue, Schema, Stream, String } from "effect"
import { Rpc, RpcGroup, RpcMiddleware, RpcTest } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError } from "../../src/index.ts"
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

// A host that takes every message and answers none, until the test closes its
// newest WebSocket.
const unansweringHost = Effect.gen(function* () {
  const sent = yield* Queue.unbounded<string | Uint8Array>()
  const newest = MutableRef.make(new Map<string, (event: Socket.WebSocketEvent) => void>())
  const socket = (): Socket.WebSocketLike => {
    const listeners = new Map<string, (event: Socket.WebSocketEvent) => void>()
    MutableRef.set(newest, listeners)
    return {
      readyState: 1,
      addEventListener: (type, listener) => {
        listeners.set(type, listener)
      },
      removeEventListener: (type) => {
        listeners.delete(type)
      },
      close: () => undefined,
      send: (message) => {
        Queue.offerUnsafe(sent, message)
      }
    }
  }
  const services = yield* Layer.build(
    ComfyClient.layerRemote({ url: "ws://host.invalid/rpc" }).pipe(
      Layer.provide(Layer.succeed(Socket.WebSocketConstructor, () => socket()))
    )
  )
  return {
    comfy: Context.get(services, ComfyClient.ComfyClient),
    // Makes a call and waits for its message, giving how the call fails.
    sending: <E>(call: Effect.Effect<unknown, E>) =>
      Effect.tap(Effect.forkChild(Effect.flip(Effect.asVoid(call))), () => Queue.take(sent)),
    messageSent: Queue.take(sent),
    answer: (data: string) => Effect.sync(() => MutableRef.get(newest).get("message")?.({ data })),
    close: (code: number) => Effect.sync(() => MutableRef.get(newest).get("close")?.({ code }))
  }
})

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
const tooLarge = new ComfyError.ComfyRequestError({
  reason: new ComfyError.ErrorStatus({
    status: 413,
    message:
      "The host closed the connection because this request was larger than it accepts; comfy serve sets that limit with --max-payload"
  })
})

const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ id: Schema.Union([Schema.String, Schema.Finite]) }))
)
const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const saying = (text: string) => ({ "1": { class_type: "Say", inputs: { text } } })

layer(Layer.empty)("A host that says nothing for a while", (it) => {
  it.effect("has 30 seconds to get one answer across", () =>
    Effect.gen(function* () {
      const { answer, comfy, messageSent } = yield* unansweringHost
      const embeddings = yield* Effect.forkChild(comfy("ListEmbeddings"))
      const { id: requestId } = yield* decodeRequest(yield* messageSent)
      // The answers to the client's pings would come after this one.
      yield* TestClock.adjust("30 seconds")
      const exit = { _tag: "Success", value: ["easynegative"] }
      yield* answer(yield* encodeMessage({ _tag: "Exit", requestId, exit }))
      assert.deepStrictEqual(yield* Fiber.join(embeddings), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("is taken for unreachable after that", () =>
    Effect.gen(function* () {
      const { comfy, sending } = yield* unansweringHost
      const calls = [
        yield* sending(comfy("ListEmbeddings")),
        yield* sending(Stream.runDrain(comfy("Run", { workflow: saying("hi") })))
      ]
      yield* TestClock.adjust("35 seconds")
      for (const call of calls) {
        assert.deepStrictEqual(yield* Fiber.join(call), unreachable)
      }
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("A host that closes the socket over a message that is too large", (it) => {
  it.effect("refuses the call with the most bytes alone, and leaves the others' outcome unknown", () =>
    Effect.gen(function* () {
      const { close, comfy, sending } = yield* unansweringHost
      const run = yield* sending(Stream.runDrain(comfy("Run", { workflow: saying("hi") })))
      // More characters than the next one, but fewer bytes.
      const longer = yield* sending(comfy("QueuePrompt", { workflow: saying(String.repeat("a", 5000)) }))
      const largest = yield* sending(comfy("QueuePrompt", { workflow: saying(String.repeat("\u{20ac}", 3000)) }))
      const last = yield* sending(comfy("GetQueue"))
      yield* close(1009)
      assert.deepStrictEqual(yield* Fiber.join(largest), tooLarge)
      for (const other of [run, longer, last]) {
        assert.deepStrictEqual(yield* Fiber.join(other), unreachable)
      }
      // Made before the socket is open again, so never sent.
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetQueue")), unreachable)

      // The next socket's messages are measured on their own.
      yield* TestClock.adjust("1 second")
      const small = yield* sending(comfy("QueuePrompt", { workflow: saying("hi") }))
      yield* close(1009)
      assert.deepStrictEqual(yield* Fiber.join(small), tooLarge)
    }).pipe(Effect.scoped)
  )

  it.effect("refuses no call when the one with the most bytes was interrupted", () =>
    Effect.gen(function* () {
      const { close, comfy, messageSent, sending } = yield* unansweringHost
      const small = yield* sending(comfy("QueuePrompt", { workflow: saying("hi") }))
      const largest = yield* sending(comfy("QueuePrompt", { workflow: saying(String.repeat("a", 5000)) }))
      yield* Fiber.interrupt(largest)
      // The client tells the host of the interruption.
      yield* messageSent
      yield* close(1009)
      assert.deepStrictEqual(yield* Fiber.join(small), unreachable)
    }).pipe(Effect.scoped)
  )

  it.effect("does not refuse a run the host has begun to answer", () =>
    Effect.gen(function* () {
      const { answer, close, comfy, messageSent } = yield* unansweringHost
      const run = yield* Effect.forkChild(
        Effect.flip(Stream.runDrain(comfy("Run", { workflow: saying(String.repeat("a", 5000)) })))
      )
      const { id: requestId } = yield* decodeRequest(yield* messageSent)
      const queued = { _tag: "Queued", promptId: "00000000-0000-4000-8000-000000000000", queueNumber: 1 }
      yield* answer(yield* encodeMessage({ _tag: "Chunk", requestId, values: [queued] }))
      // The client acknowledges the event.
      yield* messageSent
      yield* close(1009)
      assert.deepStrictEqual(yield* Fiber.join(run), unreachable)
    }).pipe(Effect.scoped)
  )

  it.effect("refuses no call when the socket closes for another reason", () =>
    Effect.gen(function* () {
      const { close, comfy, sending } = yield* unansweringHost
      const call = yield* sending(comfy("QueuePrompt", { workflow: saying(String.repeat("a", 5000)) }))
      yield* close(1006)
      assert.deepStrictEqual(yield* Fiber.join(call), unreachable)
    }).pipe(Effect.scoped)
  )
})

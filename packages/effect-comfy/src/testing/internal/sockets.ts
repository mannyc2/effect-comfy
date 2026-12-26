/** ComfyUI's side of the WebSockets open to it. */
import { Array, Effect, Latch, Option, Predicate, Schema, String, SubscriptionRef } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { type Socket } from "effect/socket"
import * as Python from "./python.ts"
import { queryParam } from "./answers.ts"
import { frame, statusFrame } from "./frames.ts"
import { FakeState, type State, features, remainingIn } from "./state.ts"

/** Sends a message to the socket of one client, or to every client's. */
export const sendTo = Effect.fnUntraced(function* (
  state: State,
  clientId: string | undefined,
  message: string | Uint8Array
) {
  const sockets = yield* SubscriptionRef.get(state.sockets)
  yield* Effect.forEach(
    Array.filter(sockets, (socket) => socket.current && (clientId === undefined || socket.clientId === clientId)),
    (socket) => Effect.andThen(socket.greeted.await, Effect.ignore(socket.writer.write(message))),
    { discard: true }
  )
})

/** Tells every client how many prompts are left. */
export const broadcastStatus = (state: State) =>
  Effect.flatMap(SubscriptionRef.get(state.prompts), (prompts) =>
    sendTo(state, undefined, statusFrame(remainingIn(prompts)))
  )

// Sends a newly upgraded socket its initial `status` and, when a prompt of
// its client is running a node, the reconnect `executing` frame.
const greet = Effect.fnUntraced(function* (state: State, writer: Socket.Writer, clientId: string) {
  const prompts = yield* SubscriptionRef.get(state.prompts)
  yield* writer.write(statusFrame(remainingIn(prompts), clientId))
  // A client that reconnects while its prompt runs is told the node the
  // prompt started last, with no prompt id.
  if (Option.isSome(prompts.lastNode) && Array.some(prompts.running, (job) => job.clientId === clientId)) {
    yield* writer.write(frame("executing", { node: prompts.lastNode.value }))
  }
})

const decodeFeatureFlags = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literal("feature_flags") }))
)

const isFeatureFlags = (message: string) => Option.isSome(decodeFeatureFlags(message))

/** ComfyUI makes a client id, `uuid.uuid4().hex`, for a socket that sends none. */
export const clientIdOf = (sent: Option.Option<string>) =>
  Option.match(
    Option.filter(sent, (id) => id !== ""),
    {
      onNone: () => Effect.map(Python.uuid4, (id) => String.replaceAll(id, "-", "")),
      onSome: (id) => Effect.succeed(id)
    }
  )

/** ComfyUI's side of one WebSocket, until it closes. */
export const serveSocket = Effect.fnUntraced(function* (clientId: string, socket: Socket.Socket) {
  const state = yield* FakeState
  const writer = yield* socket.writer
  // A socket that closed before the fake could read it has nothing to serve.
  const reader = yield* Effect.option(socket.reader)
  if (Option.isNone(reader)) {
    return
  }
  const greeted = yield* Latch.make(false)
  // ComfyUI sends nothing more to an earlier socket with the same client
  // id, which it leaves open, then greets the new one. Broadcasts wait for
  // `greeted` so they cannot overtake the initial `status` and reconnect
  // `executing` frames.
  yield* Effect.acquireRelease(
    SubscriptionRef.update(state.sockets, (sockets) => [
      ...Array.map(sockets, (s) => (s.clientId === clientId ? { ...s, current: false } : s)),
      { clientId, writer, greeted, current: true }
    ]),
    // When the socket closes, it is forgotten, and only it: ComfyUI forgets
    // whichever socket has its client id by then.
    () =>
      Effect.andThen(
        SubscriptionRef.update(state.sockets, (sockets) => Array.filter(sockets, (s) => s.writer !== writer)),
        greeted.open
      )
  )
  yield* Effect.ensuring(greet(state, writer, clientId), greeted.open)
  const hello = Option.filter(
    Option.flatMap(yield* Effect.option(reader.value.pull), (chunk) => Array.head(chunk)),
    (message) => Predicate.isString(message)
  )
  if (Option.isSome(hello)) {
    yield* SubscriptionRef.update(state.hellos, (all) => [...all, hello.value])
    // ComfyUI answers a client's first message, its feature flags, with its own.
    if (isFeatureFlags(hello.value)) {
      yield* writer.write(frame("feature_flags", yield* features))
    }
  }
  yield* Effect.ignore(Effect.forever(reader.value.pull))
})

/** Where a client opens its WebSocket. */
export const SocketRoutes = HttpRouter.add(
  "GET",
  "/ws",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const clientId = yield* clientIdOf(yield* queryParam("clientId"))
    yield* serveSocket(clientId, yield* Effect.orDie(request.upgrade))
    return HttpServerResponse.empty()
  })
)

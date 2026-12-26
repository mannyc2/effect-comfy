/** How the fake's own client reaches it: over TCP, or in memory, and losing the requests a test asks it to. */
import { Effect, FiberSet, HashSet, Layer, Option, Ref, Result, Scheduler, Schema, type Scope, String } from "effect"
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpEffect,
  HttpRouter,
  HttpServer,
  type HttpServerRequest,
  Url,
  UrlParams
} from "effect/http"
import { Socket } from "effect/socket"
import * as ComfyConnection from "../../ComfyConnection.ts"
import type * as AssetRoutes from "./assetRoutes.ts"
import * as MemorySocket from "./memorySocket.ts"
import { type Fake } from "./fake.ts"
import { Routes } from "./routes.ts"
import { type Scenario, picks, scenarios } from "./scenarios.ts"
import { clientIdOf, serveSocket } from "./sockets.ts"
import { type FakeState } from "./state.ts"

// A request body that queues a prompt, for the fake's faulty client.
const decodePromptRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ prompt: Schema.Unknown, prompt_id: Schema.optional(Schema.NullOr(Schema.String)) })
  )
)

const parseUrl = Option.liftThrowable((url: string) => new URL(url, "http://127.0.0.1"))

// Whether a request queues a prompt: a POST to ComfyUI's `/prompt`.
const queuesPrompt = (request: HttpClientRequest.HttpClientRequest) =>
  request.method === "POST" && Option.exists(parseUrl(request.url), (url) => String.endsWith(url.pathname, "/prompt"))

// Wraps a client so that it fails the way a dropped connection does, for a
// request that queues a prompt with a `DropsRequest` node before it reaches
// the server (the first time for each prompt), or with a `DropsReply` node
// after it was queued.
const losing = Effect.fnUntraced(function* (client: HttpClient.HttpClient) {
  // The prompts whose request was lost once: by prompt id, or by the whole
  // body when it names none, since a client's retry sends the same body.
  const dropped = yield* Ref.make(HashSet.empty<string>())
  const dropsFirstTime = (key: string) =>
    Ref.modify(dropped, (keys) => [!HashSet.has(keys, key), HashSet.add(keys, key)] as const)
  return HttpClient.make((request) =>
    Effect.gen(function* () {
      const body = request.body
      const text = body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(body.body) : ""
      const queued = queuesPrompt(request) ? decodePromptRequest(text) : Option.none()
      const picked = Option.match(queued, {
        onNone: () => HashSet.empty<Scenario>(),
        onSome: (prompt) => scenarios(prompt.prompt)
      })
      const transportError = new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: "connection reset" })
      })
      const key = Option.match(queued, { onNone: () => text, onSome: (prompt) => prompt.prompt_id ?? text })
      if (picks(picked, "DropsRequest") && (yield* dropsFirstTime(key))) {
        return yield* transportError
      }
      const response = yield* client.execute(request)
      if (picks(picked, "DropsReply")) {
        return yield* transportError
      }
      return response
    })
  )
})

// The connection's own client, over TCP with the global `fetch`: the
// caller's `HttpClient`, if any, stays as it is.
const FaultyHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.flatMap(HttpClient.HttpClient, (client) => losing(client))
).pipe(Layer.provide(FetchHttpClient.layer))

export const baseUrl = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  return "port" in address
    ? new URL(`http://127.0.0.1:${address.port}`)
    : yield* Effect.die("the fake ComfyUI must listen on TCP")
})

/**
 * A `ComfyConnection` to the fake, through the client that loses requests as
 * the `DropsRequest` and `DropsReply` scenarios say. That client is the
 * connection's own: the caller's `HttpClient`, if any, stays as it is. It
 * does not probe a silent socket: the fake's sockets cannot go half-open, and
 * a test that moves a TestClock past `probeAfter` would also pass the probe's
 * timeout before the fake could answer, and reconnect for nothing.
 */
export const Connection = Layer.unwrap(
  Effect.map(baseUrl, (url) => ComfyConnection.layerWithoutReactivity({ baseUrl: url, probeAfter: false }))
).pipe(Layer.provide(FaultyHttpClient))

// The address of the fake that runs in memory. No request leaves for it:
// `.invalid` names no host.
const memoryUrl = new URL("http://comfyui.invalid")

type FakeServices = Fake | FakeState | AssetRoutes.FakeAssets

// The connection's client when the fake runs in memory: Effect's fetch
// client, with a `fetch` that hands each request to the fake's routes as a
// web handler, so a request and its answer are encoded as over TCP (a
// multipart upload too), and losing requests as over TCP.
const MemoryHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const routes = yield* HttpRouter.toHttpEffect(Routes)
    const handler = HttpEffect.toWebHandlerWith<
      FakeServices,
      FakeServices | HttpServerRequest.HttpServerRequest | Scope.Scope
    >(yield* Effect.context<FakeServices>())(routes)
    return yield* losing(
      HttpClient.transformResponse(client, (response) =>
        Effect.provideService(response, FetchHttpClient.Fetch, (input, init) => handler(new Request(input, init)))
      )
    )
  })
).pipe(Layer.provide(FetchHttpClient.layer))

// The connection's `WebSocketConstructor` when the fake runs in memory: each
// socket it makes is one end of a pair, whose other end the fake serves as
// `GET /ws` serves a socket, in a fiber that ends when the socket closes or
// the layer does. A socket to any other path closes before it opens, as one
// whose handshake ComfyUI refuses.
const MemorySockets = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const runFork = yield* FiberSet.makeRuntime<Fake | FakeState>()
    const scheduler = yield* Scheduler.Scheduler
    return Socket.WebSocketConstructor.of((url) => {
      const [client, server] = MemorySocket.pair(scheduler.makeDispatcher())
      const target = Option.filter(Result.getSuccess(Url.fromString(url)), (parsed) => parsed.pathname === "/ws")
      if (Option.isNone(target)) {
        server.close(1006)
        return client
      }
      const sentId = UrlParams.getFirst(UrlParams.fromInput(target.value.searchParams), "clientId")
      runFork(
        Effect.scoped(
          Effect.gen(function* () {
            // The fake hears of the socket after the client has it, as over a network.
            yield* Effect.yieldNow
            const clientId = yield* clientIdOf(sentId)
            // The pair is made already, so the fake closes its end as it stops serving it.
            yield* Effect.addFinalizer(() => Effect.sync(() => server.close(1000)))
            const socket = yield* Socket.fromWebSocket(Effect.succeed(server), { disableReconnects: true })
            yield* Effect.ignore(serveSocket(clientId, socket))
          })
        )
      )
      return client
    })
  })
)

/** Not probing a silent socket either, for the reason `Connection` gives. */
export const MemoryConnection = ComfyConnection.layerWithoutReactivity({ baseUrl: memoryUrl, probeAfter: false }).pipe(
  Layer.provide(Layer.mergeAll(MemoryHttpClient, MemorySockets))
)

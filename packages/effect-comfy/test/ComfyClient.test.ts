import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Cause,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Layer,
  MutableRef,
  Option,
  Order,
  Predicate,
  PubSub,
  Queue,
  Random,
  Record,
  Redacted,
  Ref,
  Result,
  Schedule,
  Schema,
  Scope,
  Stream,
  String
} from "effect"
import {
  FetchHttpClient,
  Headers,
  HttpBody,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  type HttpServer
} from "effect/http"
import { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import {
  ComfyClient,
  ComfyConnection,
  ComfyError,
  ComfyEvents,
  ComfyHandlers,
  ComfyRpcs,
  ComfySchema,
  PromptState
} from "../src/index.ts"
import { socketProtocolLayer } from "../src/internal/remoteClient.ts"
import { Graph } from "../src/graph/index.ts"
import { ApiWorkflow, EditorWorkflow, Template } from "../src/workflow/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import * as Png from "../src/testing/internal/png.ts"
import { objectInfo, subgraphEditor, txt2img, txt2imgEditor, upscale } from "../src/testing/Samples.ts"
import {
  FakeComfyNode,
  hostThrough,
  refusedAddress,
  refusingHttpClient,
  UnreachableComfyHost
} from "./FakeComfyNode.ts"
import * as Nodes from "./fixtures/nodes.ts"

// Narrows to the expected error, or fails the test.
const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail(`unexpected error: ${Formatter.format(value)}`)

// The in-process client the library ships, over the fake ComfyUI.
const Env = Layer.mergeAll(ComfyHandlers.layer, ComfyClient.layerFromConnection).pipe(Layer.provideMerge(FakeComfyNode))

const client = ComfyClient.ComfyClient

const promptIdOf = (id: string) => ComfySchema.PromptId.make(id)
const workflowPath = (path: string) => ComfySchema.WorkflowPath.make(path)
const galleryName = (name: string) => ComfySchema.GalleryName.make(name)

const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const tags = (events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Array.map(events, (event) =>
    ComfySchema.RunEvent.match(event, {
      Queued: () => "Queued",
      Started: () => "Started",
      Cached: () => "Cached",
      Executing: (e) => `Executing ${e.nodeId}`,
      Progress: (e) => `Progress ${e.value}/${e.max}`,
      ProgressState: (e) => `ProgressState ${Record.keys(e.nodes).length}`,
      Preview: (e) => `Preview ${e.nodeId}`,
      Executed: (e) => `Executed ${e.nodeId}`,
      Succeeded: () => "Succeeded"
    })
  )

const posted = (path: string) => Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted(path))

const uploadBodies = Effect.flatMap(FakeComfy.Fake, (fake) => fake.uploadBodies)

const lastUpload = Effect.map(uploadBodies, (bodies) => Option.getOrElse(Array.last(bodies), () => ""))

// The first messages of the first `count` WebSocket clients, once they have come.
const hellos = (count: number) =>
  Effect.flatMap(FakeComfy.Fake, (fake) =>
    Effect.map(Stream.runHead(Stream.filter(fake.hellos, (all) => all.length >= count)), (reached) =>
      Option.getOrElse(reached, (): ReadonlyArray<string> => [])
    )
  )

// Runs a stream in the background: its events, then how it ended, come through the queue.
const inBackground = <A, E>(stream: Stream.Stream<A, E>) => Stream.toQueue(stream, { capacity: "unbounded" })

layer(Env, { buildPerTest: true })("ComfyConnection", (it) => {
  it.effect("asks for previews with metadata, then reports the connection and the queue", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const events = yield* connection.events
      const connected = yield* PubSub.take(events)
      const status = yield* PubSub.take(events)
      assert.deepStrictEqual(connected, ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.deepStrictEqual(status, ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 0 }))
      assert.deepStrictEqual(yield* hellos(1), [ComfyEvents.featureFlags])
    }).pipe(Effect.scoped)
  )

  it.effect("reconnects at once each time the server closes a socket that was up for a second", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const events = yield* connection.events
      // Each connection starts with `Connected`, `Status` and `FeatureFlags`.
      yield* PubSub.takeBetween(events, 3, 3)
      // The test clock moves only to keep each socket up for a second, so
      // each reconnect happens without a backoff.
      for (const connects of [2, 3]) {
        yield* TestClock.adjust("1 second")
        yield* fake.dropSockets
        assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
        yield* PubSub.takeBetween(events, 2, 2)
        assert.strictEqual(yield* connection.connects, connects)
      }
      // Every new socket asks for preview metadata again.
      assert.lengthOf(yield* hellos(3), 3)
    }).pipe(Effect.scoped)
  )

  it.effect("gives no one a socket that closed, while the onDisconnect hook runs", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const made = yield* Deferred.make<ComfyConnection.ComfyConnection["Service"]>()
      const found = yield* Queue.unbounded<boolean>()
      const context = yield* Layer.build(
        ComfyConnection.layer({ baseUrl, reconnect: Schedule.spaced("1 second") }).pipe(
          Layer.provide(
            Layer.succeed(ComfyConnection.ConnectionHooks, {
              onConnect: Effect.void,
              onDisconnect: Deferred.await(made).pipe(
                Effect.flatMap((connection) => Effect.scoped(connection.events)),
                Effect.timeoutOption("1 second"),
                Effect.option,
                Effect.flatMap((events) => Queue.offer(found, Option.isSome(Option.flatten(events)))),
                Effect.asVoid
              )
            })
          )
        )
      )
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      yield* Deferred.succeed(made, connection)
      yield* connection.events
      yield* TestClock.adjust("1 second")
      const states = yield* Stream.toQueue(connection.state, { capacity: "unbounded" })
      yield* Queue.take(states)
      yield* (yield* FakeComfy.Fake).dropSockets
      assert.deepStrictEqual(yield* Queue.take(states), ComfyConnection.ConnectionState.cases.Reconnecting.make({}))
      yield* TestClock.adjust("1 second")
      assert.isFalse(yield* Queue.take(found))
    }).pipe(Effect.scoped)
  )

  it.effect("reports its state, and runs its hooks, as the socket connects, drops, comes back and closes", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const webSocket = yield* Socket.WebSocketConstructor
      const sockets = MutableRef.make(true)
      const calls = yield* Queue.unbounded<string>()
      const scope = yield* Scope.make()
      const context = yield* Layer.buildWithScope(
        ComfyConnection.layer({ baseUrl, reconnect: Schedule.spaced("1 second") }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, (url, options) =>
              MutableRef.get(sockets) ? webSocket(url, options) : refusedSocket
            ),
            Layer.succeed(ComfyConnection.ConnectionHooks, {
              onConnect: Queue.offer(calls, "connect"),
              onDisconnect: Queue.offer(calls, "disconnect")
            })
          ])
        ),
        scope
      )
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      const states = yield* Stream.toQueue(connection.state, { capacity: "unbounded" })
      const { cases } = ComfyConnection.ConnectionState
      assert.deepStrictEqual(yield* Queue.take(states), cases.Idle.make({}))
      yield* connection.events
      assert.deepStrictEqual(yield* Queue.takeN(states, 2), [cases.Connecting.make({}), cases.Connected.make({})])
      assert.strictEqual(yield* Queue.take(calls), "connect")

      // Up for a second, so the socket is tried again as soon as it closes.
      yield* TestClock.adjust("1 second")
      MutableRef.set(sockets, false)
      yield* (yield* FakeComfy.Fake).dropSockets
      assert.deepStrictEqual(yield* Queue.take(states), cases.Reconnecting.make({}))
      assert.strictEqual(yield* Queue.take(calls), "disconnect")
      MutableRef.set(sockets, true)
      // A try that was refused gives up opening after 10 seconds; the next
      // comes a second later.
      yield* TestClock.adjust("11 seconds")
      assert.deepStrictEqual(yield* Queue.take(states), cases.Connected.make({}))
      assert.strictEqual(yield* Queue.take(calls), "connect")

      yield* Scope.close(scope, Exit.void)
      assert.strictEqual(yield* Queue.take(calls), "disconnect")
      assert.strictEqual(yield* Queue.size(calls), 0)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps the socket up when a hook fails", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(
        ComfyConnection.layer({ baseUrl }).pipe(
          Layer.provide(
            Layer.succeed(ComfyConnection.ConnectionHooks, {
              onConnect: Effect.die("a bug"),
              onDisconnect: Effect.void
            })
          )
        )
      )
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      const events = yield* connection.events
      assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.strictEqual(yield* connection.connects, 1)
    }).pipe(Effect.scoped)
  )
})

// A WebSocket the server refused: closed before it opened.
const refusedSocket: Socket.WebSocketLike = {
  readyState: 3,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  close: () => undefined,
  send: () => undefined
}

// A WebSocket whose handshake is never answered, as when a firewall drops it.
const unopenedSocket: Socket.WebSocketLike = { ...refusedSocket, readyState: 0 }

// A WebSocket that opens, but nothing is ever said on it: a server that is
// not ComfyUI, or a proxy that took the socket and lost ComfyUI.
const silentSocket: Socket.WebSocketLike = { ...refusedSocket, readyState: 1 }

// A WebSocket that stays connecting until the test opens it, then says nothing.
const openableSilentSocket = (onOpenReady: (open: () => void) => void): Socket.WebSocketLike => {
  const listeners = new Map<string, (event: Socket.WebSocketEvent) => void>()
  const socket = {
    readyState: 0,
    addEventListener: (type: string, listener: (event: Socket.WebSocketEvent) => void) => {
      listeners.set(type, listener)
      if (type === "open") {
        onOpenReady(() => {
          socket.readyState = 1
          listeners.get("open")?.({})
        })
      }
    },
    removeEventListener: (type: string) => {
      listeners.delete(type)
    },
    close: () => undefined,
    send: () => undefined
  }
  return socket
}

// A WebSocket that opens and answers the client's first message with
// ComfyUI's status, then closes, as a proxy that cannot keep it does.
const shortLivedSocket = (): Socket.WebSocketLike => {
  const listeners = new Map<string, (event: Socket.WebSocketEvent) => void>()
  return {
    readyState: 1,
    addEventListener: (type, listener) => {
      listeners.set(type, listener)
    },
    removeEventListener: (type) => {
      listeners.delete(type)
    },
    close: () => undefined,
    send: () => {
      listeners.get("message")?.({ data: '{"type":"status","data":{"status":{"exec_info":{"queue_remaining":0}}}}' })
      listeners.get("close")?.({ code: 1000 })
    }
  }
}

// A server whose every WebSocket is the one `socket` makes, counting the
// attempts, with no REST API.
const socketServer = (socket: () => Socket.WebSocketLike, options: Partial<ComfyConnection.Options>) =>
  Effect.gen(function* () {
    const attempts = MutableRef.make(0)
    const services = yield* Layer.build(
      ComfyConnection.layer({ baseUrl: new URL("http://comfy.invalid"), ...options }).pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("no REST API"))
          )
        ),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor, () => {
            MutableRef.increment(attempts)
            return socket()
          })
        )
      )
    )
    return {
      connection: Context.get(services, ComfyConnection.ComfyConnection),
      attempts: Effect.sync(() => MutableRef.get(attempts))
    }
  })

// A server that refuses every WebSocket.
const refusingServer = (options: Partial<ComfyConnection.Options>) => socketServer(() => refusedSocket, options)

// What building a connection with these options dies with, if anything.
const defectOf = (options: Partial<ComfyConnection.Options>) =>
  Effect.map(Effect.exit(refusingServer(options)), (exit) => Result.getOrUndefined(Exit.findDefect(exit)))

const invalidOption = (option: string, value: string, expected: string) =>
  new ComfyConnection.InvalidOption({ option, value, expected })

// Where a connection to `baseUrl` sends a request for `/prompt`, then where it
// opens its WebSocket, on a network that refuses both.
const addressesOf = (baseUrl: string) =>
  Effect.gen(function* () {
    const addresses = MutableRef.make<ReadonlyArray<string>>([])
    const reach = (address: string) => MutableRef.update(addresses, (all) => [...all, address])
    const services = yield* Layer.build(
      ComfyConnection.layer({ baseUrl: new URL(baseUrl), clientId: "me", reconnect: Schedule.recurs(0) }).pipe(
        Layer.provide([
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request, url) =>
              Effect.andThen(
                Effect.sync(() => reach(url.href)),
                Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED" })
                  })
                )
              )
            )
          ),
          Layer.succeed(Socket.WebSocketConstructor, (url) => {
            reach(url)
            return refusedSocket
          })
        ])
      )
    )
    const connection = Context.get(services, ComfyConnection.ComfyConnection)
    yield* Effect.exit(connection.http.get("/api/prompt"))
    yield* Effect.exit(Effect.scoped(connection.events))
    return { baseUrl: connection.baseUrl.href, addresses: MutableRef.get(addresses) }
  })

layer(Layer.empty)("ComfyConnection settings", (it) => {
  it.effect("tries the WebSocket again on its schedule, and stops waiting after the connect timeout", () =>
    Effect.gen(function* () {
      const server = yield* refusingServer({ connectTimeout: "3 seconds", reconnect: Schedule.spaced("1 second") })
      const events = yield* Effect.forkChild(Effect.scoped(server.connection.events))
      yield* TestClock.adjust("2500 millis")
      assert.strictEqual(yield* server.attempts, 3)
      yield* TestClock.adjust("1 second")
      const exit = yield* Fiber.await(events)
      assert.deepStrictEqual(
        exit,
        Exit.fail(new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) }))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("stays closed when the reconnect schedule ends, until the next events call", () =>
    Effect.gen(function* () {
      const server = yield* refusingServer({ connectTimeout: "1 second", reconnect: Schedule.recurs(1) })
      const first = yield* Effect.forkChild(Effect.scoped(server.connection.events))
      yield* TestClock.adjust("10 seconds")
      assert.isTrue(Exit.isFailure(yield* Fiber.await(first)))
      assert.strictEqual(yield* server.attempts, 2)
      const second = yield* Effect.forkChild(Effect.scoped(server.connection.events))
      yield* TestClock.adjust("10 seconds")
      assert.isTrue(Exit.isFailure(yield* Fiber.await(second)))
      assert.strictEqual(yield* server.attempts, 4)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "reports trying to connect, then giving up when the reconnect schedule ends, until the next events call",
    () =>
      Effect.gen(function* () {
        const server = yield* refusingServer({ connectTimeout: "1 second", reconnect: Schedule.recurs(1) })
        const states = yield* Stream.toQueue(server.connection.state, { capacity: "unbounded" })
        const { cases } = ComfyConnection.ConnectionState
        assert.deepStrictEqual(yield* Queue.take(states), cases.Idle.make({}))
        for (const _ of [1, 2]) {
          const events = yield* Effect.forkChild(Effect.scoped(server.connection.events))
          yield* TestClock.adjust("30 seconds")
          assert.isTrue(Exit.isFailure(yield* Fiber.await(events)))
          assert.deepStrictEqual(yield* Queue.takeN(states, 2), [cases.Connecting.make({}), cases.GaveUp.make({})])
        }
      }).pipe(Effect.scoped)
  )

  it.effect("refuses a base URL that no HTTP request or WebSocket can reach", () =>
    Effect.gen(function* () {
      const refused = invalidOption(
        "baseUrl",
        "a URL of another scheme, or one without its http://",
        "an http:, https:, ws: or wss: URL"
      )
      // The same words for each, so none repeats a user name, a password or a
      // token. `admin:` and `localhost:` are read as the scheme.
      for (const address of [
        "ftp://comfy.test/",
        "tcp://admin:hunter2@comfy.test:8188/?token=abc#top",
        "admin:hunter2@comfy.test:8188",
        "localhost:8188"
      ]) {
        assert.deepStrictEqual(yield* defectOf({ baseUrl: new URL(address) }), refused)
      }
      assert.isUndefined(yield* defectOf({ baseUrl: new URL("wss://comfy.test/") }))
    }).pipe(Effect.scoped)
  )

  it.effect("refuses checks that are not finite and longer than zero, or not sooner than giving up", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* defectOf({ checkAfter: 0 }),
        invalidOption("checkAfter", "0", "a finite duration longer than zero")
      )
      assert.deepStrictEqual(
        yield* defectOf({ unreachableAfter: "-1 second" }),
        invalidOption("unreachableAfter", '"-1 second"', "a finite duration longer than zero")
      )
      assert.deepStrictEqual(
        yield* defectOf({ checkAfter: Duration.infinity }),
        invalidOption("checkAfter", Formatter.format(Duration.infinity), "a finite duration longer than zero")
      )
      assert.deepStrictEqual(
        yield* defectOf({ unreachableAfter: Duration.infinity }),
        invalidOption("unreachableAfter", Formatter.format(Duration.infinity), "a finite duration longer than zero")
      )
      assert.deepStrictEqual(
        yield* defectOf({ checkAfter: "1 minute" }),
        invalidOption("checkAfter", '"1 minute"', "shorter than unreachableAfter (30s)")
      )
      assert.isUndefined(yield* defectOf({ checkAfter: "1 second", unreachableAfter: "2 seconds" }))
    }).pipe(Effect.scoped)
  )

  it.effect("refuses a connect timeout that is not finite and longer than zero", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* defectOf({ connectTimeout: 0 }),
        invalidOption("connectTimeout", "0", "a finite duration longer than zero")
      )
      assert.deepStrictEqual(
        yield* defectOf({ connectTimeout: "-5 seconds" }),
        invalidOption("connectTimeout", '"-5 seconds"', "a finite duration longer than zero")
      )
      assert.deepStrictEqual(
        yield* defectOf({ connectTimeout: Duration.infinity }),
        invalidOption("connectTimeout", Formatter.format(Duration.infinity), "a finite duration longer than zero")
      )
    }).pipe(Effect.scoped)
  )

  it.effect("refuses a probeAfter that is neither a finite duration longer than zero nor false", () =>
    Effect.gen(function* () {
      const expected = "a finite duration longer than zero, or false"
      assert.deepStrictEqual(yield* defectOf({ probeAfter: 0 }), invalidOption("probeAfter", "0", expected))
      assert.deepStrictEqual(
        yield* defectOf({ probeAfter: "-1 second" }),
        invalidOption("probeAfter", '"-1 second"', expected)
      )
      assert.deepStrictEqual(
        yield* defectOf({ probeAfter: Duration.infinity }),
        invalidOption("probeAfter", Formatter.format(Duration.infinity), expected)
      )
      assert.isUndefined(yield* defectOf({ probeAfter: false }))
      assert.isUndefined(yield* defectOf({ probeAfter: "1 second" }))
    }).pipe(Effect.scoped)
  )

  it.effect("waits as long as the connect timeout for a socket to open", () =>
    Effect.gen(function* () {
      const server = yield* socketServer(() => unopenedSocket, {
        connectTimeout: "30 seconds",
        reconnect: Schedule.spaced("1 second")
      })
      yield* Effect.forkChild(Effect.scoped(server.connection.events))
      yield* TestClock.adjust("20 seconds")
      assert.strictEqual(yield* server.attempts, 1)
      yield* TestClock.adjust("11500 millis")
      assert.strictEqual(yield* server.attempts, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("tries again when a socket opens but ComfyUI says nothing within the connect timeout", () =>
    Effect.gen(function* () {
      const server = yield* socketServer(() => silentSocket, {
        connectTimeout: "3 seconds",
        reconnect: Schedule.spaced("1 second")
      })
      yield* Effect.forkChild(Effect.scoped(server.connection.events))
      yield* TestClock.adjust("2500 millis")
      assert.strictEqual(yield* server.attempts, 1)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual(yield* server.attempts, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("shares one connectTimeout budget across opening the socket and waiting for the first message", () =>
    Effect.gen(function* () {
      const openers = MutableRef.make<ReadonlyArray<() => void>>([])
      const server = yield* socketServer(
        () => openableSilentSocket((open) => MutableRef.update(openers, (all) => [...all, open])),
        {
          connectTimeout: "3 seconds",
          reconnect: Schedule.spaced("1 second")
        }
      )
      yield* Effect.forkChild(Effect.scoped(server.connection.events))
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual(yield* server.attempts, 1)
      // Opening 2 seconds into the 3-second budget leaves 1 second for the first message.
      MutableRef.get(openers)[0]?.()
      yield* TestClock.adjust("500 millis")
      assert.strictEqual(yield* server.attempts, 1)
      yield* TestClock.adjust("1500 millis")
      assert.strictEqual(yield* server.attempts, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("cleans up its subscription immediately when events fails inside a long-lived scope", () =>
    Effect.gen(function* () {
      const server = yield* refusingServer({ connectTimeout: "1 second", reconnect: Schedule.recurs(0) })
      const callerScope = yield* Scope.make()
      const exit = yield* Effect.exit(Scope.provide(server.connection.events, callerScope))
      assert.isTrue(Exit.isFailure(exit))
      assert.isTrue(Predicate.isTagged(callerScope.state, "Empty"))
      yield* Scope.close(callerScope, Exit.void)
    }).pipe(Effect.scoped)
  )

  it.effect("tries again on the schedule, not at once, after a socket that closed soon after it connected", () =>
    Effect.gen(function* () {
      const server = yield* socketServer(() => shortLivedSocket(), { reconnect: Schedule.spaced("1 second") })
      const states = yield* Stream.toQueue(server.connection.state, { capacity: "unbounded" })
      const { cases } = ComfyConnection.ConnectionState
      assert.deepStrictEqual(yield* Queue.take(states), cases.Idle.make({}))
      // The socket has closed again by the time `events` looks, so it waits.
      yield* Effect.forkChild(Effect.scoped(server.connection.events))
      assert.deepStrictEqual(yield* Queue.takeN(states, 3), [
        cases.Connecting.make({}),
        cases.Connected.make({}),
        cases.Reconnecting.make({})
      ])
      yield* TestClock.adjust("500 millis")
      assert.strictEqual(yield* server.attempts, 1)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual(yield* server.attempts, 3)
    }).pipe(Effect.scoped)
  )

  it.effect("reaches ComfyUI under the base URL's path, on its host, without the base's query or fragment", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* addressesOf("http://127.0.0.1:8188"), {
        baseUrl: "http://127.0.0.1:8188/",
        addresses: ["http://127.0.0.1:8188/api/prompt", "ws://127.0.0.1:8188/ws?clientId=me"]
      })
      assert.deepStrictEqual(yield* addressesOf("https://comfy.test/proxy/comfy/?token=a#top"), {
        baseUrl: "https://comfy.test/proxy/comfy/",
        addresses: ["https://comfy.test/proxy/comfy/api/prompt", "wss://comfy.test/proxy/comfy/ws?clientId=me"]
      })
      // A ws: or wss: base URL names the same server: requests go over
      // http: or https:, which an HTTP client can send, and the WebSocket
      // keeps its scheme.
      assert.deepStrictEqual(yield* addressesOf("wss://comfy.test/proxy/?token=a#top"), {
        baseUrl: "https://comfy.test/proxy/",
        addresses: ["https://comfy.test/proxy/api/prompt", "wss://comfy.test/proxy/ws?clientId=me"]
      })
      assert.deepStrictEqual(yield* addressesOf("ws://127.0.0.1:8188"), {
        baseUrl: "http://127.0.0.1:8188/",
        addresses: ["http://127.0.0.1:8188/api/prompt", "ws://127.0.0.1:8188/ws?clientId=me"]
      })
      // A path that starts with two slashes, as a host does after a scheme.
      assert.deepStrictEqual(yield* addressesOf("http://comfy.test//other.test/"), {
        baseUrl: "http://comfy.test//other.test/",
        addresses: ["http://comfy.test//other.test/api/prompt", "ws://comfy.test//other.test/ws?clientId=me"]
      })
    }).pipe(Effect.scoped)
  )

  it.effect("fails events at once when the reconnect schedule ends, before the connect timeout", () =>
    Effect.gen(function* () {
      const server = yield* refusingServer({ connectTimeout: "1 minute", reconnect: Schedule.recurs(2) })
      const exit = yield* Effect.exit(Effect.scoped(server.connection.events))
      assert.deepStrictEqual(
        exit,
        Exit.fail(new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) }))
      )
      assert.strictEqual(yield* server.attempts, 3)
    }).pipe(Effect.scoped)
  )
})

// What ComfyUI does with a probe, `GET /prompt`: answers with its "queue";
// "refused" fails as a refused connection does; "silent" never answers; a
// `status` or a `body` is answered instead of the queue; `queueAfter` answers
// with the queue once the effect is done.
type ProbeAnswer =
  | "queue"
  | "refused"
  | "silent"
  | { readonly status: number; readonly cutShort?: boolean }
  | { readonly body: string }
  | { readonly queueAfter: Effect.Effect<unknown> }

// A body whose connection is reset before its end.
const brokenBody = () => new ReadableStream({ pull: (controller) => controller.error("ECONNRESET") })

const respond = (request: HttpClientRequest.HttpClientRequest, response: Response) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, response))

// ComfyUI in process, as a connection's socket and probes see it, so the test
// clock moves through every probe. Each socket is greeted with the queue's
// length and told of every change, until `cutOff`: the sockets open then hear
// nothing more, and nothing reports them closed, as when a NAT forgets them.
// `POST /prompt` queues a prompt; `GET /prompt` answers as `answerProbes`
// says.
const scriptedComfy = (options: Partial<ComfyConnection.Options>) =>
  Effect.gen(function* () {
    const queue = MutableRef.make(0)
    const answer = MutableRef.make<ProbeAnswer>("queue")
    const probes = MutableRef.make(0)
    const opened = MutableRef.make(0)
    const hearing = MutableRef.make<ReadonlyArray<(frame: string) => void>>([])
    const status = () =>
      `{"type":"status","data":{"status":{"exec_info":{"queue_remaining":${MutableRef.get(queue)}}}}}`
    const tellAll = (frame: string) => {
      for (const say of MutableRef.get(hearing)) {
        say(frame)
      }
    }
    const socket = (): Socket.WebSocketLike => {
      const listeners = new Map<string, (event: Socket.WebSocketEvent) => void>()
      const say = (data: string) => listeners.get("message")?.({ data })
      return {
        readyState: 1,
        addEventListener: (type, listener) => {
          listeners.set(type, listener)
        },
        removeEventListener: (type) => {
          listeners.delete(type)
        },
        close: () => MutableRef.update(hearing, (all) => Array.filter(all, (other) => other !== say)),
        // The connection's first message; ComfyUI greets a socket with its queue.
        send: () => {
          MutableRef.update(hearing, (all) => [...all, say])
          say(status())
        }
      }
    }
    const queueInfo = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.suspend(() => respond(request, new Response(`{"exec_info":{"queue_remaining":${MutableRef.get(queue)}}}`)))
    const http = HttpClient.make((request, url) =>
      Effect.suspend(() => {
        if (url.pathname !== "/api/prompt") {
          return Effect.die(`this ComfyUI has no ${url.pathname}`)
        }
        if (request.method === "POST") {
          MutableRef.update(queue, (length) => length + 1)
          tellAll(status())
          return respond(request, new Response('{"prompt_id":"p","number":1,"node_errors":{}}'))
        }
        MutableRef.increment(probes)
        const route = MutableRef.get(answer)
        if (route === "queue") {
          return queueInfo(request)
        }
        if (route === "refused") {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED" })
            })
          )
        }
        if (route === "silent") {
          return Effect.never
        }
        if ("status" in route) {
          const body = route.cutShort === true ? brokenBody() : "proxy error"
          return respond(request, new Response(body, { status: route.status }))
        }
        if ("body" in route) {
          return respond(request, new Response(route.body))
        }
        return Effect.andThen(route.queueAfter, queueInfo(request))
      })
    )
    const services = yield* Layer.build(
      ComfyConnection.layer({ baseUrl: new URL("http://comfy.test"), ...options }).pipe(
        Layer.provide([
          Layer.succeed(HttpClient.HttpClient, http),
          Layer.succeed(Socket.WebSocketConstructor, () => {
            MutableRef.increment(opened)
            return socket()
          })
        ])
      )
    )
    const connection = Context.get(services, ComfyConnection.ComfyConnection)
    return {
      connection,
      // Subscribes, and reads the greeting: `Connected`, then the queue.
      greeted: Effect.tap(connection.events, (events) => PubSub.takeBetween(events, 2, 2)),
      // Another client changes the queue, and ComfyUI tells every socket.
      setQueue: (length: number) =>
        Effect.sync(() => {
          MutableRef.set(queue, length)
          tellAll(status())
        }),
      // The queue changes, and ComfyUI has yet to tell the sockets.
      setQueueUntold: (length: number) => Effect.sync(() => MutableRef.set(queue, length)),
      tell: Effect.sync(() => tellAll(status())),
      // A custom node's message, which says nothing of the queue.
      chatter: Effect.sync(() => tellAll('{"type":"crystools.monitor","data":{}}')),
      cutOff: Effect.sync(() => MutableRef.set(hearing, [])),
      answerProbes: (next: ProbeAnswer) => Effect.sync(() => MutableRef.set(answer, next)),
      probes: Effect.sync(() => MutableRef.get(probes)),
      opened: Effect.sync(() => MutableRef.get(opened))
    }
  })

// Waits until the connection is set to probe again in `seconds`, on the test
// clock: once it has read a probe's answer, it sleeps until the next probe.
// The answer comes over the network, or, from a web `Response`, through a
// promise, and the test clock waits for neither. Any fiber sleeping as long
// passes for the connection.
const probesAgainIn = (seconds: number) =>
  TestClock.testClockWith((clock) => {
    const at = clock.stateUnsafe().timestamp + seconds * 1000
    return Effect.suspend(() =>
      Effect.fromOption(Array.findFirst(clock.stateUnsafe().sleeps, ([wakesAt]) => wakesAt === at))
    ).pipe(Effect.retry({ times: 400, schedule: Schedule.spaced("5 millis") }), TestClock.withLive)
  })

layer(Layer.empty)("ComfyConnection probes", (it) => {
  it.effect("probes a socket silent for probeAfter, again every probeAfter, and keeps it while the queue agrees", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      yield* comfy.greeted
      yield* TestClock.adjust("29 seconds")
      assert.strictEqual(yield* comfy.probes, 0)
      yield* TestClock.adjust("1 second")
      assert.strictEqual(yield* comfy.probes, 1)
      yield* probesAgainIn(30)
      yield* TestClock.adjust("30 seconds")
      assert.strictEqual(yield* comfy.probes, 2)
      yield* probesAgainIn(30)
      // A prompt queued through the connection, then done, the socket hearing
      // of both: it missed nothing, and the next probe is 30 seconds after it
      // last spoke.
      yield* comfy.connection.http.post("/api/prompt")
      yield* TestClock.adjust("10 seconds")
      yield* comfy.setQueue(0)
      yield* TestClock.adjust("29 seconds")
      assert.strictEqual(yield* comfy.probes, 2)
      yield* TestClock.adjust("1 second")
      assert.strictEqual(yield* comfy.probes, 3)
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.opened, 1)
      assert.strictEqual(yield* comfy.connection.connects, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("does not probe a socket that speaks, though it says only what a custom node sends", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      yield* comfy.greeted
      for (const _ of [1, 2, 3, 4]) {
        yield* TestClock.adjust("20 seconds")
        yield* comfy.chatter
      }
      assert.strictEqual(yield* comfy.probes, 0)
    }).pipe(Effect.scoped)
  )

  it.effect("opens a new socket when two probes in a row find that the socket missed a change of the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      const states = yield* Stream.toQueue(comfy.connection.state, { capacity: "unbounded" })
      const { cases } = ComfyConnection.ConnectionState
      assert.deepStrictEqual(yield* Queue.take(states), cases.Idle.make({}))
      const events = yield* comfy.greeted
      yield* comfy.cutOff
      // Another client queues a prompt, and the socket does not hear of it.
      yield* comfy.setQueue(1)
      yield* TestClock.adjust("30 seconds")
      assert.strictEqual(yield* comfy.probes, 1)
      // One probe is not enough: the status message may be on its way.
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.opened, 1)
      yield* TestClock.adjust("30 seconds")
      assert.strictEqual(yield* comfy.probes, 2)
      assert.deepStrictEqual(yield* PubSub.takeBetween(events, 2, 2), [
        ComfyEvents.ServerEvent.cases.Connected.make({}),
        ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 1 })
      ])
      assert.strictEqual(yield* comfy.opened, 2)
      assert.strictEqual(yield* comfy.connection.connects, 2)
      assert.deepStrictEqual(yield* Queue.takeN(states, 4), [
        cases.Connecting.make({}),
        cases.Connected.make({}),
        cases.Reconnecting.make({}),
        cases.Connected.make({})
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a socket whose status message comes after a probe found it behind", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      yield* comfy.greeted
      yield* comfy.setQueueUntold(1)
      yield* TestClock.adjust("30 seconds")
      yield* probesAgainIn(30)
      yield* comfy.tell
      yield* TestClock.adjust("30 seconds")
      yield* probesAgainIn(30)
      yield* TestClock.adjust("30 seconds")
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.probes, 3)
      assert.strictEqual(yield* comfy.opened, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("counts two probes that find the socket behind as in a row only when it said nothing between them", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      const events = yield* comfy.greeted
      yield* comfy.setQueueUntold(1)
      yield* TestClock.adjust("30 seconds")
      yield* probesAgainIn(30)
      yield* TestClock.adjust("10 seconds")
      yield* comfy.chatter
      yield* TestClock.adjust("30 seconds")
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.probes, 2)
      assert.strictEqual(yield* comfy.opened, 1)
      yield* TestClock.adjust("30 seconds")
      assert.isTrue(ComfyEvents.ServerEvent.guards.Other(yield* PubSub.take(events)))
      assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.strictEqual(yield* comfy.probes, 3)
    }).pipe(Effect.scoped)
  )

  it.effect("opens a new socket when it missed a prompt queued through the connection, though the queue is back", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      const events = yield* comfy.greeted
      yield* TestClock.adjust("10 seconds")
      yield* comfy.cutOff
      // The prompt runs and ends while the socket hears nothing, so the
      // queue's length at each probe is the one the socket knows.
      yield* comfy.connection.http.post("/api/prompt")
      yield* comfy.setQueue(0)
      yield* TestClock.adjust("20 seconds")
      assert.strictEqual(yield* comfy.probes, 1)
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.opened, 1)
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* PubSub.take(events), ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.strictEqual(yield* comfy.opened, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("opens a new socket at once when ComfyUI does not answer a probe, or answers that it cannot yet", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({ connectTimeout: "5 seconds" })
      const events = yield* comfy.greeted
      const reconnected = Effect.map(PubSub.takeBetween(events, 2, 2), (greeting) => greeting[0])
      yield* comfy.answerProbes("refused")
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* reconnected, ComfyEvents.ServerEvent.cases.Connected.make({}))
      yield* comfy.answerProbes({ status: 502 })
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* reconnected, ComfyEvents.ServerEvent.cases.Connected.make({}))
      yield* comfy.answerProbes({ status: 502, cutShort: true })
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* reconnected, ComfyEvents.ServerEvent.cases.Connected.make({}))
      // A probe left without an answer gets `connectTimeout`.
      yield* comfy.answerProbes("silent")
      yield* TestClock.adjust("30 seconds")
      assert.strictEqual(yield* comfy.probes, 4)
      yield* TestClock.adjust("4 seconds")
      assert.strictEqual(yield* comfy.opened, 4)
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* reconnected, ComfyEvents.ServerEvent.cases.Connected.make({}))
      assert.strictEqual(yield* comfy.opened, 5)
      assert.strictEqual(yield* comfy.connection.connects, 5)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps the socket when ComfyUI's answer says nothing of the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      yield* comfy.greeted
      yield* comfy.cutOff
      yield* comfy.setQueue(1)
      // A server without `GET /prompt`, one that refuses the request, and one
      // that answers with a page.
      for (const answer of [{ status: 404 }, { status: 401 }, { body: "<html></html>" }]) {
        yield* comfy.answerProbes(answer)
        yield* TestClock.adjust("30 seconds")
        yield* probesAgainIn(30)
      }
      assert.strictEqual(yield* comfy.probes, 3)
      assert.strictEqual(yield* comfy.opened, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a socket that speaks while a probe runs, whatever the probe finds", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({})
      yield* comfy.greeted
      // ComfyUI does not answer the probe, and the socket speaks meanwhile.
      yield* comfy.answerProbes("silent")
      yield* TestClock.adjust("30 seconds")
      yield* comfy.chatter
      yield* TestClock.adjust("10 seconds")
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.opened, 1)
      // The queue moves without the socket hearing, and a status message
      // that reports it comes while the probe runs, which finds the queue
      // moved again.
      const answered = yield* Deferred.make<void>()
      yield* comfy.answerProbes({ queueAfter: Deferred.await(answered) })
      yield* comfy.setQueueUntold(2)
      yield* TestClock.adjust("30 seconds")
      yield* comfy.setQueueUntold(3)
      yield* comfy.tell
      yield* comfy.setQueueUntold(4)
      yield* Deferred.succeed(answered, undefined)
      yield* probesAgainIn(30)
      // That probe did not count: this one, which finds the socket behind,
      // would be the second in a row.
      yield* comfy.answerProbes("queue")
      yield* comfy.cutOff
      yield* TestClock.adjust("30 seconds")
      yield* probesAgainIn(30)
      assert.strictEqual(yield* comfy.probes, 3)
      assert.strictEqual(yield* comfy.opened, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("closes a socket nobody has listened to for closeAfter, and opens one for the next listener", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({ closeAfter: "10 seconds", probeAfter: false })
      const states = yield* Stream.toQueue(comfy.connection.state, { capacity: "unbounded" })
      const { cases } = ComfyConnection.ConnectionState
      const opening = [cases.Connecting.make({}), cases.Connected.make({})]
      assert.deepStrictEqual(yield* Queue.take(states), cases.Idle.make({}))
      // Two at once, and another within the time: the socket stays.
      yield* Effect.scoped(Effect.all([comfy.greeted, comfy.connection.events]))
      assert.deepStrictEqual(yield* Queue.takeN(states, 2), opening)
      yield* TestClock.adjust("9 seconds")
      yield* Effect.scoped(Effect.andThen(comfy.connection.events, TestClock.adjust("1 minute")))
      yield* TestClock.adjust("9 seconds")
      assert.strictEqual(yield* comfy.opened, 1)
      assert.strictEqual(yield* Queue.size(states), 0)

      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Queue.take(states), cases.Idle.make({}))
      yield* Effect.scoped(comfy.greeted)
      assert.deepStrictEqual(yield* Queue.takeN(states, 2), opening)
      assert.strictEqual(yield* comfy.opened, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("never probes with probeAfter false", () =>
    Effect.gen(function* () {
      const comfy = yield* scriptedComfy({ probeAfter: false })
      yield* comfy.greeted
      yield* comfy.cutOff
      yield* comfy.setQueue(1)
      yield* TestClock.adjust("10 minutes")
      assert.strictEqual(yield* comfy.probes, 0)
      assert.strictEqual(yield* comfy.opened, 1)
    }).pipe(Effect.scoped)
  )
})

// What the network between a client and the fake does with one request:
// "passes" it to the fake; "refused" fails it as a refused connection does,
// before it reaches the fake; "silent" never answers it; "lost" passes it,
// then drops the connection before the answer. `status` is a proxy's answer,
// given after passing the request on when `reaches`; `passesAfter` passes it
// once the effect is done; `answersAfter` passes it, then holds the answer
// until the effect is done.
type Route =
  | "passes"
  | "refused"
  | "silent"
  | "lost"
  | { readonly status: number; readonly reaches?: boolean }
  | { readonly passesAfter: Effect.Effect<unknown> }
  | { readonly answersAfter: Effect.Effect<unknown> }

interface Network {
  readonly http: Route | ((request: { readonly method: string; readonly path: string }) => Route)
  readonly sockets: boolean
}

const up: Network = { http: "passes", sockets: true }
const down: Network = { http: "refused", sockets: false }

// `http` behind a network that routes each request as `routes` says when it is
// made. The path of every request it keeps from the fake or its answer is
// added to `failed`.
const gate = (
  http: HttpClient.HttpClient,
  routesNow: () => Network["http"],
  failed: MutableRef.MutableRef<ReadonlyArray<string>>
): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.suspend(() => {
      const path = new URL(request.url).pathname
      const routes = routesNow()
      const route = Predicate.isFunction(routes) ? routes({ method: request.method, path }) : routes
      if (route === "passes") {
        return http.execute(request)
      }
      if (Predicate.isObject(route) && "passesAfter" in route) {
        return Effect.andThen(route.passesAfter, http.execute(request))
      }
      if (Predicate.isObject(route) && "answersAfter" in route) {
        return Effect.tap(http.execute(request), () => route.answersAfter)
      }
      MutableRef.update(failed, (paths) => [...paths, path])
      const dropped = new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED" })
      })
      if (route === "refused") {
        return Effect.fail(dropped)
      }
      if (route === "silent") {
        return Effect.never
      }
      if (route === "lost") {
        return Effect.andThen(http.execute(request), Effect.fail(dropped))
      }
      const answer = Effect.sync(() =>
        HttpClientResponse.fromWeb(request, new Response("proxy error", { status: route.status }))
      )
      return route.reaches === true ? Effect.andThen(http.execute(request), answer) : answer
    })
  )

// `http` with a bug: a request to `path` dies.
const diesOn = (path: string, http: HttpClient.HttpClient): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    new URL(request.url).pathname === path ? Effect.die(`a bug reading ${path}`) : http.execute(request)
  )

// A client of the fake over a network the test cuts and restores, with its
// connection. The path of every request the network keeps from the fake or
// its answer is kept; while the sockets are cut, every WebSocket is refused.
// The socket tries again every second. It does not probe a silent socket, so
// the requests kept are the checks of streams following prompts; probes have
// tests of their own.
const cuttable = Effect.gen(function* () {
  const network = MutableRef.make(up)
  const failed = MutableRef.make<ReadonlyArray<string>>([])
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  const http = yield* HttpClient.HttpClient
  const webSocket = yield* Socket.WebSocketConstructor
  const gated = gate(http, () => MutableRef.get(network).http, failed)
  const context = yield* Layer.build(
    Layer.fresh(ComfyClient.layerFromConnection).pipe(
      Layer.provideMerge(ComfyConnection.layer({ baseUrl, reconnect: Schedule.spaced("1 second"), probeAfter: false })),
      Layer.provide(Layer.succeed(HttpClient.HttpClient, gated)),
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor, (url, options) =>
          MutableRef.get(network).sockets ? webSocket(url, options) : refusedSocket
        )
      )
    )
  )
  return {
    comfy: Context.get(context, ComfyClient.ComfyClient),
    connection: Context.get(context, ComfyConnection.ComfyConnection),
    reach: (next: Network) => Effect.sync(() => MutableRef.set(network, next)),
    failed: Effect.sync(() => MutableRef.get(failed))
  }
})

// Waits for an event the subscription has, or will have, that matches.
const waitFor = (
  subscription: PubSub.Subscription<ComfyEvents.ServerEvent>,
  matches: (event: ComfyEvents.ServerEvent) => boolean
) => Effect.repeat(PubSub.take(subscription), { until: matches })

const PostedId = Schema.Struct({ prompt_id: ComfySchema.PromptId })

// The prompt id of each prompt posted.
const postedIds = Effect.flatMap(posted("/prompt"), (bodies) =>
  Effect.forEach(bodies, (body) =>
    Effect.map(Effect.orDie(Schema.decodeUnknownEffect(PostedId)(body)), (decoded) => decoded.prompt_id)
  )
)

describeDecode()

function describeDecode() {
  layer(Env, { buildPerTest: true })("decodeFrame", (it) => {
    it.effect("ignores incomplete messages and frames it cannot read", () =>
      Effect.sync(() => {
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame('{"type":"progress_state","data":{"nodes":{}}}')))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame('{"data":{"type":"status"}}')))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame("not json")))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame('{"type":"progress","data":{"value":"half"}}')))
        assert.isTrue(Option.isNone(ComfyEvents.decodeFrame(new Uint8Array([0, 0, 0, 3, 0, 0]))))
      })
    )

    it.effect("gives a message of a type it does not know as it came, and never one of a type it does", () =>
      Effect.sync(() => {
        const { Other } = ComfyEvents.ServerEvent.cases
        assert.deepStrictEqual(
          ComfyEvents.decodeFrame('{"type":"crystools.monitor","data":{"gpus":[{"vram":0.5}]}}'),
          Option.some(Other.make({ type: "crystools.monitor", data: { gpus: [{ vram: 0.5 }] } }))
        )
        // `send_sync` sends any JSON as the data, and an extension could leave it out.
        assert.deepStrictEqual(
          Array.map(['{"type":"a","data":null}', '{"type":"b","data":"text"}', '{"type":"c"}'], (frame) =>
            ComfyEvents.decodeFrame(frame)
          ),
          [
            Option.some(Other.make({ type: "a", data: null })),
            Option.some(Other.make({ type: "b", data: "text" })),
            Option.some(Other.make({ type: "c", data: null }))
          ]
        )
        for (const type of [
          "status",
          "execution_start",
          "execution_cached",
          "executing",
          "progress",
          "progress_state",
          "executed",
          "execution_success",
          "execution_error",
          "execution_interrupted",
          "logs",
          "feature_flags",
          "assets.seed.started",
          "assets.seed.progress",
          "assets.seed.fast_complete",
          "assets.seed.enrich_complete",
          "assets.seed.completed",
          "assets.seed.cancelled",
          "assets.seed.paused",
          "assets.seed.resumed",
          "assets.seed.error",
          "asset_export",
          "agent_status",
          "chat.waiting",
          "chat.input_closed",
          "chat.output"
        ]) {
          assert.deepStrictEqual(ComfyEvents.decodeFrame(`{"type":"${type}","data":null}`), Option.none(), type)
        }
      })
    )

    it.effect("decodes progress_state frames with subgraph metadata", () =>
      Effect.sync(() => {
        const event = ComfyEvents.decodeFrame(
          Formatter.formatJson({
            type: "progress_state",
            data: {
              prompt_id: "p1",
              workflow_id: "wf-1",
              nodes: {
                "10:3": {
                  value: 4,
                  max: 20,
                  state: "running",
                  node_id: "10:3",
                  prompt_id: "p1",
                  display_node_id: "10",
                  parent_node_id: "10",
                  real_node_id: "3"
                },
                "9": {
                  value: 1,
                  max: 1,
                  state: "finished",
                  display_node_id: null,
                  parent_node_id: null,
                  real_node_id: null
                }
              }
            }
          })
        )
        assert.deepStrictEqual(
          event,
          Option.some(
            ComfyEvents.ServerEvent.cases.ProgressState.make({
              promptId: promptIdOf("p1"),
              nodes: {
                "10:3": {
                  nodeId: "10:3",
                  value: 4,
                  max: 20,
                  state: "running",
                  displayNodeId: "10",
                  parentNodeId: "10",
                  realNodeId: "3"
                },
                "9": {
                  nodeId: "9",
                  value: 1,
                  max: 1,
                  state: "finished"
                }
              }
            })
          )
        )
      })
    )

    it.effect("marks an ExecutionBlocked error as blocked", () =>
      Effect.sync(() => {
        const event = ComfyEvents.decodeFrame(
          Formatter.formatJson({
            type: "execution_error",
            data: {
              prompt_id: "p",
              node_id: "5",
              node_type: "Blocker",
              executed: [],
              exception_message: "blocked",
              exception_type: "ExecutionBlocked",
              traceback: [],
              current_inputs: [],
              current_outputs: []
            }
          })
        )
        assert.isTrue(Option.isSome(event) && ComfyEvents.ServerEvent.guards.ExecutionBlocked(event.value))
      })
    )

    it.effect("reads a null node id as no node id", () =>
      Effect.sync(() => {
        const event = ComfyEvents.decodeFrame(
          Formatter.formatJson({ type: "execution_interrupted", data: { prompt_id: "p", node_id: null } })
        )
        assert.deepStrictEqual(
          event,
          Option.some(
            ComfyEvents.ServerEvent.cases.ExecutionInterrupted.make({ promptId: promptIdOf("p"), nodeId: undefined })
          )
        )
      })
    )
  })
}

layer(Env, { buildPerTest: true })("REST procedures", (it) => {
  it.effect("reads the server's stats, nodes, models and embeddings", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats")
      assert.strictEqual(stats.system.comfyui_version, "0.3.40")
      assert.strictEqual(stats.devices[0]?.index, 0)
      const nodes = yield* comfy("GetObjectInfo", {})
      assert.strictEqual(nodes.KSampler?.category, "sampling")
      assert.deepStrictEqual(nodes.KSampler?.output, ["LATENT"])
      assert.deepStrictEqual(Record.keys(yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })), ["KSampler"])
      assert.deepStrictEqual(yield* comfy("ListModelFolders"), ["checkpoints", "loras", "vae"])
      assert.strictEqual((yield* comfy("ListModels", { folder: "checkpoints" })).length, 2)
      const missing = yield* comfy("ListModels", { folder: "nope" }).pipe(Effect.flip)
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.strictEqual(missing.message, 'ComfyUI has no model folder named "nope"')
      assert.strictEqual(missing.status, 404)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("sends ComfyUI's request bodies for the queue, history and memory", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* comfy("CancelQueued", { promptIds: [promptIdOf("a"), promptIdOf("b")] })
      yield* comfy("ClearQueue")
      yield* comfy("Interrupt", { promptId: promptIdOf("a") })
      yield* comfy("Interrupt", { promptId: promptIdOf("b"), any: undefined })
      yield* comfy("Interrupt", { any: true })
      yield* comfy("Interrupt", { any: true, promptId: undefined })
      yield* comfy("FreeMemory", {})
      yield* comfy("FreeMemory", { unloadModels: false })
      yield* comfy("DeleteHistory", { promptIds: [promptIdOf("c")] })
      yield* comfy("ClearHistory")
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: ["a", "b"] }, { clear: true }])
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: "a" }, { prompt_id: "b" }, {}, {}])
      assert.deepStrictEqual(yield* posted("/free"), [
        { unload_models: true, free_memory: true },
        { unload_models: false, free_memory: true }
      ])
      assert.deepStrictEqual(yield* posted("/history"), [{ delete: ["c"] }, { clear: true }])
    }).pipe(Effect.scoped)
  )

  it.effect("downloads and uploads images", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const bytes = yield* comfy("GetImage", { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" })
      assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
      const missing = yield* comfy("GetImage", { filename: "nope.png", subfolder: "", type: "output" }).pipe(
        Effect.flip
      )
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.strictEqual(missing.status, 404)
      const uploaded = yield* comfy("UploadImage", {
        image: new Uint8Array([1, 2, 3]),
        filename: "cat.png",
        subfolder: "pets"
      })
      assert.deepStrictEqual(uploaded, { filename: "cat.png", subfolder: "pets", type: "input" })
      const body = yield* lastUpload
      assert.include(body, 'name="image"; filename="cat.png"')
      assert.notInclude(body, 'name="overwrite"')
    }).pipe(Effect.scoped)
  )

  it.effect("lists the queue in run order, though ComfyUI sends a heap", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const first = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const second = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const queue = yield* comfy("GetQueue")
      assert.deepStrictEqual(queue, { running: [], pending: [first, second] })
    }).pipe(Effect.scoped)
  )

  it.effect("rejects an invalid workflow with ComfyUI's error type and node errors", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* comfy("QueuePrompt", { workflow: workflow("BadNode") }).pipe(Effect.flip)
      const failed = expectError(ComfyError.PromptValidationError, error)
      assert.strictEqual(failed.errorType, "prompt_outputs_failed_validation")
      // The fake leaves out the issue's `extra_info`, which is read as `{}`.
      assert.deepStrictEqual(failed.nodeErrors, {
        "9": {
          classType: "BadNode",
          dependentOutputs: ["9"],
          errors: [
            { type: "required_input_missing", message: "Required input is missing", details: "images", extraInfo: {} }
          ]
        }
      })
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a call that dies from ending the client's other calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provide(
            ComfyConnection.layer({ baseUrl }).pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, diesOn("/api/embeddings", http)))
            )
          )
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const queues = yield* inBackground(comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      assert.isTrue(Exit.hasDies(yield* Effect.exit(comfy("ListEmbeddings"))))
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("Run", (it) => {
  it.effect("follows a prompt to its outputs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(tags(events), [
        "Queued",
        "Started",
        "Cached",
        "ProgressState 1",
        "Executing 3",
        "ProgressState 1",
        "Progress 1/2",
        "ProgressState 1",
        "Progress 2/2",
        "ProgressState 1",
        "ProgressState 2",
        "Executing 9",
        "Executed 9",
        "ProgressState 2",
        "Succeeded"
      ])
      const promptId = events[0]?.promptId ?? assert.fail("no events")
      assert.deepStrictEqual(
        events.at(-1),
        ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { images: [FakeComfy.outputImage] } } })
      )
      const history = yield* comfy("GetHistory", { promptId })
      assert.isTrue(ComfySchema.HistoryEntry.guards.Succeeded(history[0]))
    }).pipe(Effect.scoped)
  )

  it.effect("reports the state of each node it runs, so that PromptState times and finishes every one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const states = yield* Stream.runCollect(PromptState.fold(comfy("Run", { workflow: workflow("KSampler") })))
      const last = states.at(-1) ?? assert.fail("no snapshot")
      assert.deepStrictEqual(last.finishedNodes, ["3", "9"])
      assert.deepStrictEqual(Record.keys(last.nodeMs ?? {}), ["3", "9"])
    }).pipe(Effect.scoped)
  )

  it.effect("sends live previews when asked", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const previews = Array.filter(events, (event) => ComfySchema.RunEvent.guards.Preview(event))
      assert.strictEqual(previews.length, 1)
      assert.strictEqual(previews[0]?.format, "jpeg")
      assert.deepStrictEqual(previews[0]?.image, FakeComfy.previewBytes)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with the node's error when a node raises", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Fails") })).pipe(Effect.flip)
      const failed = expectError(ComfyError.RunFailed, error)
      assert.strictEqual(failed.nodeId, "3")
      assert.strictEqual(failed.classType, "KSampler")
      assert.strictEqual(failed.exceptionType, "torch.OutOfMemoryError")
      assert.strictEqual(failed.message, "CUDA out of memory")
      assert.isTrue(ComfyError.isOutOfMemory(failed))
      const [entry] = yield* comfy("GetHistory", { promptId: failed.promptId })
      const recorded = expectError(ComfySchema.HistoryEntry.cases.Failed, entry)
      assert.strictEqual(recorded.message, "CUDA out of memory")
      assert.isTrue(ComfyError.isOutOfMemory(recorded))
    }).pipe(Effect.scoped)
  )

  it.effect("deletes a prompt from the history, and deleting it again succeeds", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const failed = expectError(
        ComfyError.RunInterrupted,
        yield* Stream.runCollect(comfy("Run", { workflow: workflow("Interrupted") })).pipe(Effect.flip)
      )
      assert.lengthOf(yield* comfy("GetHistory", { promptId: failed.promptId }), 1)
      yield* comfy("DeleteHistory", { promptIds: [failed.promptId] })
      yield* comfy("DeleteHistory", { promptIds: [failed.promptId] })
      assert.deepStrictEqual(yield* comfy("GetHistory", { promptId: failed.promptId }), [])
    }).pipe(Effect.scoped)
  )

  it.effect("fails with RunInterrupted when the prompt is interrupted", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Interrupted") })).pipe(Effect.flip)
      const failed = expectError(ComfyError.RunInterrupted, error)
      assert.strictEqual(failed.nodeId, "3")
      const [entry] = yield* comfy("GetHistory", { promptId: failed.promptId })
      assert.isTrue(ComfySchema.HistoryEntry.guards.Interrupted(entry))
    }).pipe(Effect.scoped)
  )

  it.effect("fails with PromptValidationError before anything is queued", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const error = yield* Stream.runCollect(comfy("Run", { workflow: workflow("BadNode") })).pipe(Effect.flip)
      assert.instanceOf(error, ComfyError.PromptValidationError)
    }).pipe(Effect.scoped)
  )

  it.effect("runs under a prompt id made beforehand, and reads the images from the outputs", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      assert.isTrue(Schema.is(ComfySchema.NewPromptId)(promptId))
      // A new id is a random UUID, version 4.
      assert.isTrue(Schema.is(Schema.String.check(Schema.isUUID(4)))(promptId))
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: workflow("KSampler"), promptId }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])
      assert.lengthOf(yield* comfy("GetHistory", { promptId }), 1)
      assert.deepStrictEqual(ComfySchema.imagesOf({ "4": { text: ["hi"] }, "9": { images: [{ filename: 1 }] } }), [])
    }).pipe(Effect.scoped)
  )

  it.effect("interrupts its running prompt when the stream stops early", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      const events = yield* Stream.runCollect(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      assert.deepStrictEqual(tags(events), ["Queued", "Started"])
      // The prompt runs until something interrupts it, so it ends only if the stream did.
      const ended = yield* Stream.runDrain(comfy("WatchPrompt", { promptId })).pipe(Effect.flip)
      assert.strictEqual(expectError(ComfyError.RunInterrupted, ended).promptId, promptId)
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }])
      assert.deepStrictEqual(yield* posted("/queue"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("takes its prompt off the queue when the stream stops before the prompt starts", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      yield* Stream.runDrain(Stream.take(comfy("Run", { workflow: workflow("Waits"), promptId }), 1))
      yield* Stream.runDrain(
        Stream.take(
          Stream.filter(comfy("QueueStatus"), (queue) => queue.pending.length === 0),
          1
        )
      )
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: [promptId] }])
      // The deleted prompt never runs, and the next one runs without a release.
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(yield* comfy("GetHistory", { promptId }), [])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels nothing when the prompt ends or was never queued", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }))
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("Fails") })).pipe(Effect.flip)
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("BadNode") })).pipe(Effect.flip)
      yield* Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
      assert.deepStrictEqual(yield* posted("/queue"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("follows the prompt ComfyUI already has with its id instead of queueing it again", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const promptId = yield* ComfySchema.randomPromptId
      const entry = yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      const run = yield* inBackground(comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(yield* Queue.take(run), ComfySchema.RunEvent.cases.Queued.make(entry))
      yield* fake.release
      assert.strictEqual(tags(yield* Queue.collect(run)).at(-1), "Succeeded")
      // Once the prompt finished, the same id ends at once, with how it ended.
      const again = yield* Stream.runCollect(comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(tags(again), ["Succeeded"])
      assert.lengthOf(yield* posted("/prompt"), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("queues again under its id a prompt that was interrupted, and fails again with one that failed", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const busy = { workflow: workflow("Busy"), promptId }
      const first = yield* Stream.runCollect(
        Stream.takeUntil(network.comfy("Run", busy), (event) => ComfySchema.RunEvent.guards.Started(event))
      )
      // Stopping the stream interrupted the prompt.
      expectError(ComfyError.RunInterrupted, yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId }))))
      const again = yield* inBackground(network.comfy("Run", busy))
      const [queued, started] = yield* Queue.takeN(again, 2)
      assert.deepStrictEqual(tags([queued ?? assert.fail("no events"), started ?? assert.fail("no events")]), [
        "Queued",
        "Started"
      ])
      assert.notDeepEqual(queued, first[0])
      // The history keeps the interrupted run under this id until the new one
      // ends; a check that finds it goes on to the queue, and on.
      const checked = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) => (path === "/api/queue" ? { passesAfter: Deferred.succeed(checked, undefined) } : "passes"),
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      yield* Deferred.await(checked)
      yield* fake.release
      assert.strictEqual(tags(yield* Queue.collect(again)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }])

      // A prompt that failed stays failed: running it again needs a new id.
      const failing = { workflow: workflow("Fails"), promptId: yield* ComfySchema.randomPromptId }
      const failed = yield* Effect.flip(Stream.runDrain(comfy("Run", failing)))
      assert.deepStrictEqual(yield* Effect.flip(Stream.runDrain(comfy("Run", failing))), failed)
      assert.lengthOf(yield* posted("/prompt"), 3)
    }).pipe(Effect.scoped)
  )
})

// The ways to queue a workflow under an id of the caller's.
const queueings = [
  {
    procedure: "Run",
    send: (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) =>
      Stream.runDrain(comfy("Run", { workflow: workflow("KSampler"), promptId }))
  },
  {
    procedure: "QueuePrompt",
    send: (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) =>
      Effect.asVoid(comfy("QueuePrompt", { workflow: workflow("KSampler"), promptId }))
  },
  {
    procedure: "RunTemplate",
    send: (comfy: ComfyClient.ComfyClient["Service"], promptId: ComfySchema.PromptId) =>
      Stream.runDrain(
        comfy("RunTemplate", {
          source: inline(upscale),
          uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } },
          promptId
        })
      )
  }
]

layer(Env, { buildPerTest: true })("Calls at once with one prompt id", (it) => {
  it.effect.each(
    Array.cartesianWith(queueings, queueings, (first, second) => ({
      calls: `${first.procedure} and ${second.procedure}`,
      first,
      second
    }))
  )("queue it once, and both succeed: $calls", ({ first, second }) =>
    Effect.gen(function* () {
      const comfy = yield* client
      const promptId = yield* ComfySchema.randomPromptId
      yield* Effect.all([first.send(comfy, promptId), second.send(comfy, promptId)], {
        concurrency: "unbounded",
        discard: true
      })
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.isAtMost((yield* uploadBodies).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("the second queues its own prompt when the first stops while posting, once that one is cancelled", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = network.comfy("Run", { workflow: workflow("Waits"), promptId })
      // ComfyUI has the first post, and its answer never comes.
      const reached = yield* Deferred.make<void>()
      const posts = MutableRef.make(0)
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/prompt" && MutableRef.getAndIncrement(posts) === 0
            ? { answersAfter: Effect.andThen(Deferred.succeed(reached, undefined), Effect.never) }
            : "passes",
        sockets: true
      })
      const first = yield* Effect.forkScoped(Stream.runDrain(run))
      yield* Deferred.await(reached)
      const second = yield* inBackground(run)
      yield* Fiber.interrupt(first)
      assert.deepStrictEqual(tags([yield* Queue.take(second)]), ["Queued"])
      yield* fake.release
      assert.strictEqual(tags(yield* Queue.collect(second)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: [promptId] }])
      assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
    }).pipe(Effect.scoped)
  )

  it.effect("the second can be stopped while it waits for the first", () =>
    Effect.gen(function* () {
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const reached = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/prompt"
            ? { answersAfter: Effect.andThen(Deferred.succeed(reached, undefined), Effect.never) }
            : "passes",
        sockets: true
      })
      const queue = network.comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      yield* Effect.forkScoped(queue)
      yield* Deferred.await(reached)
      const second = yield* Effect.forkScoped(queue, { startImmediately: true })
      yield* Fiber.interrupt(second)
      assert.deepStrictEqual(yield* postedIds, [promptId])
    }).pipe(Effect.scoped)
  )
})

// The platform's WebSockets, which `cutOff` cuts off: the sockets open then
// hear nothing more, and nothing reports them closed, as when a NAT forgets
// them. Sockets opened after work.
const cuttableSockets = Effect.gen(function* () {
  const webSocket = yield* Socket.WebSocketConstructor
  const deaf = MutableRef.make<ReadonlyArray<MutableRef.MutableRef<boolean>>>([])
  const constructor: Socket.WebSocketConstructor["Service"] = (url, options) => {
    const socket = webSocket(url, options)
    const cut = MutableRef.make(false)
    MutableRef.update(deaf, (all) => [...all, cut])
    const heard = new Map<(event: Socket.WebSocketEvent) => void, (event: Socket.WebSocketEvent) => void>()
    return {
      get readyState() {
        return socket.readyState
      },
      addEventListener: (type, listener, listenerOptions) => {
        const filtered =
          type === "message"
            ? (event: Socket.WebSocketEvent) => {
                if (!MutableRef.get(cut)) {
                  listener(event)
                }
              }
            : listener
        heard.set(listener, filtered)
        socket.addEventListener(type, filtered, listenerOptions)
      },
      removeEventListener: (type, listener) => socket.removeEventListener(type, heard.get(listener) ?? listener),
      close: (code, reason) => socket.close(code, reason),
      send: (data) => socket.send(data)
    }
  }
  return {
    constructor,
    cutOff: Effect.sync(() => {
      for (const cut of MutableRef.get(deaf)) {
        MutableRef.set(cut, true)
      }
    })
  }
})

// The client in `Env` watches the prompts from its own connection, which the
// test never cuts. The test clock moves only when a test moves it.
layer(Env, { buildPerTest: true })("A run over a network that fails", (it) => {
  const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

  it.effect("ends when its socket drops while the prompt finishes, once the socket is back", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      yield* network.reach({ http: "passes", sockets: false })
      yield* fake.dropSockets
      // The prompt finishes while the socket is down, so its events are lost.
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      yield* network.reach(up)
      // The socket is back within a second, too soon for a check without events.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
      assert.deepStrictEqual(yield* posted("/queue"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("ends with its socket down, reading the history when no event comes, through a read left unanswered", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      yield* network.reach(down)
      yield* fake.dropSockets
      // No event for 5 seconds: the history is read, and the read is refused.
      yield* TestClock.adjust("5 seconds")
      yield* network.reach({ http: "passes", sockets: false })
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      // The next read finds the prompt finished, though the socket is still down.
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
      assert.deepStrictEqual(yield* network.failed, [`/api/history/${promptId}`])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when ComfyUI has not answered for 30 seconds, and leaves the prompt to a run with the same id", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const first = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(first)
      yield* network.reach(down)
      yield* fake.dropSockets
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(first)), unreachable)
      // It only read the history: it did not try to cancel the prompt.
      assert.deepStrictEqual(Array.dedupe(yield* network.failed), [`/api/history/${promptId}`])

      yield* network.reach(up)
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      const second = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      // The socket tries again.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(tags(yield* Queue.collect(second)), ["Succeeded"])
      assert.lengthOf(yield* posted("/prompt"), 1)
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run without an id of its own once Queued has given its id", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits") }))
      const queued = expectError(ComfySchema.RunEvent.cases.Queued, yield* Queue.take(run))
      yield* network.reach(down)
      yield* fake.dropSockets
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), unreachable)
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [
        { promptId: queued.promptId, queueNumber: queued.queueNumber }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when ComfyUI takes its checks but never answers, though the socket stays open", () =>
    Effect.gen(function* () {
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      // As a ComfyUI that is stopped or deadlocked: its sockets stay open, and nothing answers.
      yield* network.reach({ http: "silent", sockets: true })
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), unreachable)
      // One check, left without an answer until the 30 seconds were up.
      assert.deepStrictEqual(yield* network.failed, [`/api/history/${promptId}`])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when its checks keep failing, though events keep coming", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      const seen = yield* network.connection.events
      // A proxy passes the socket, but answers every read of the history with 502.
      yield* network.reach({
        http: ({ path }) => (String.startsWith(path, "/api/history/") ? { status: 502 } : "passes"),
        sockets: true
      })
      // Another client queues a prompt every 4 seconds, and each queue change reaches the socket.
      yield* Effect.forEach(
        Array.range(1, 10),
        () =>
          Effect.gen(function* () {
            yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
            yield* waitFor(seen, (event) => ComfyEvents.ServerEvent.guards.Status(event))
            yield* TestClock.adjust("4 seconds")
          }),
        { discard: true }
      )
      const error = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(Queue.collect(run)))
      assert.strictEqual(error.status, 502)
    }).pipe(Effect.scoped)
  )

  it.effect("reports the events that came before the end a check found", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const seen = yield* network.connection.events
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Busy"), promptId }))
      const started = yield* Queue.takeN(run, 7)
      assert.deepStrictEqual(tags(started), [
        "Queued",
        "Started",
        "Cached",
        "ProgressState 1",
        "Executing 3",
        "ProgressState 1",
        "Progress 1/2"
      ])
      // No news for 5 seconds: the check's read of the history is held until
      // the prompt has finished and its last events reached the socket.
      const finished = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          String.startsWith(path, "/api/history/") ? { passesAfter: Deferred.await(finished) } : "passes",
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      yield* fake.release
      yield* waitFor(seen, (event) => ComfyEvents.ServerEvent.guards.Executing(event) && event.nodeId === null)
      yield* Deferred.succeed(finished, undefined)
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), [
        "ProgressState 1",
        "Progress 2/2",
        "ProgressState 1",
        "ProgressState 2",
        "Executing 9",
        "Executed 9",
        "ProgressState 2",
        "Succeeded"
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("does not report missing a prompt that finishes between its checks of the history and the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      // With the socket down, a check finds the prompt not in the history; its
      // read of the queue is held until the prompt has finished.
      const asked = yield* Deferred.make<void>()
      const finished = yield* Deferred.make<void>()
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/queue"
            ? { passesAfter: Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(finished)) }
            : "passes",
        sockets: false
      })
      yield* fake.dropSockets
      yield* TestClock.adjust("5 seconds")
      yield* Deferred.await(asked)
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      yield* Deferred.succeed(finished, undefined)
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves alone a prompt another client queued under its id, though its stream fails", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const entry = yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(yield* Queue.take(run), ComfySchema.RunEvent.cases.Queued.make(entry))
      // A check fails for good, so the stream fails; the stream's finalizer
      // has run by the time the failure arrives.
      yield* network.reach({
        http: ({ path }) => (String.startsWith(path, "/api/history/") ? { status: 404 } : "passes"),
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      expectError(ComfyError.ComfyRequestError, yield* Effect.flip(Queue.collect(run)))
      assert.deepStrictEqual(yield* posted("/queue"), [])
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [entry])
    }).pipe(Effect.scoped)
  )

  it.effect("takes a prompt nobody can find off the queue when its post is answered with an error", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* cuttable
      // A proxy passes the post on to ComfyUI, which queues the prompt, then answers 504 itself.
      yield* network.reach({
        http: ({ path }) => (path === "/api/prompt" ? { status: 504, reaches: true } : "passes"),
        sockets: true
      })
      const error = yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits") })))
      assert.strictEqual(expectError(ComfyError.ComfyRequestError, error).status, 504)
      // The caller has no id to find the prompt by, so the run took it off the queue.
      const promptIds = yield* postedIds
      assert.deepStrictEqual(yield* posted("/queue"), [{ delete: promptIds }])
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels nothing when it fails before posting, though an earlier try queued the prompt", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const network = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      // The post reaches ComfyUI, but a proxy answers 504: the caller retries with the same id.
      yield* network.reach({
        http: ({ path }) => (path === "/api/prompt" ? { status: 504, reaches: true } : "passes"),
        sockets: true
      })
      yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits"), promptId })))
      // The retry's look at the queue is refused for good (a proxy that wants a
      // login); the queue answers again after that.
      const reads = MutableRef.make(0)
      yield* network.reach({
        http: ({ method, path }) =>
          method === "GET" && path === "/api/queue" && MutableRef.getAndIncrement(reads) === 0
            ? { status: 401 }
            : "passes",
        sockets: true
      })
      const error = yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits"), promptId })))
      assert.strictEqual(expectError(ComfyError.ComfyRequestError, error).status, 401)
      assert.deepStrictEqual(yield* posted("/queue"), [])
      assert.deepStrictEqual(
        Array.map((yield* comfy("GetQueue")).pending, (entry) => entry.promptId),
        [promptId]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("ends a run whose socket a NAT forgot, once probes find the socket behind and it opens a new one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const sockets = yield* cuttableSockets
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(ComfyConnection.layer({ baseUrl, probeAfter: "2 seconds" })),
          Layer.provide(Layer.succeed(Socket.WebSocketConstructor, sockets.constructor))
        )
      )
      const probing = Context.get(context, ComfyClient.ComfyClient)
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      const seen = yield* connection.events
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(probing("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(tags([yield* Queue.take(run)]), ["Queued"])
      yield* waitFor(seen, (event) => ComfyEvents.ServerEvent.guards.Status(event) && event.queueRemaining === 1)
      // The prompt runs and ends while the socket hears nothing: the socket
      // still says one prompt is queued.
      yield* sockets.cutOff
      yield* fake.release
      yield* Stream.runDrain(comfy("WatchPrompt", { promptId }))
      yield* TestClock.adjust("2 seconds")
      yield* probesAgainIn(2)
      yield* TestClock.adjust("2 seconds")
      assert.deepStrictEqual(tags(yield* Queue.collect(run)), ["Succeeded"])
      assert.strictEqual(yield* connection.connects, 2)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("WatchPrompt", (it) => {
  it.effect("leaves the prompt running when the watch stops, and the queue reports it running", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { promptId } = yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      yield* Stream.runDrain(
        Stream.take(
          Stream.filter(comfy("QueueStatus"), (queue) => queue.running.length === 1),
          1
        )
      )
      assert.deepStrictEqual(
        Array.map((yield* comfy("GetQueue")).running, (entry) => entry.promptId),
        [promptId]
      )
      yield* Stream.runDrain(Stream.take(comfy("WatchPrompt", { promptId }), 1))
      yield* fake.release
      const outputs = yield* ComfySchema.outputsOf(comfy("WatchPrompt", { promptId }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [FakeComfy.outputImage])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("follows a queued prompt until it finishes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const { promptId } = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const events = yield* Queue.unbounded<ComfySchema.RunEvent>()
      const fiber = yield* comfy("WatchPrompt", { promptId }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      )
      const [queued] = yield* Queue.takeN(events, 1)
      assert.deepStrictEqual(queued, ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 0 }))
      yield* fake.release
      yield* Fiber.join(fiber)
      const rest = yield* Queue.takeAll(events)
      assert.strictEqual(tags(rest).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("follows a prompt another client queued, which sends this one no events", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const promptId = promptIdOf("5a0c1f0e-6a4e-4c1b-9d43-2f7e0b8a9c11")
      yield* connection.http.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/prompt"), {
          prompt: workflow("Waits"),
          prompt_id: promptId,
          client_id: "someone-else"
        })
      )
      const events = yield* Queue.unbounded<ComfySchema.RunEvent>()
      const fiber = yield* comfy("WatchPrompt", { promptId }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      )
      yield* Queue.take(events)
      yield* fake.release
      yield* Fiber.join(fiber)
      // Only the queue changes reach this connection; the end comes from the history.
      assert.deepStrictEqual(tags(yield* Queue.takeAll(events)), ["Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("ends at once for a finished prompt, and fails for an unknown one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const ran = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler") }))
      const promptId = ran[0]?.promptId ?? assert.fail("no events")
      assert.deepStrictEqual(tags(yield* Stream.runCollect(comfy("WatchPrompt", { promptId }))), ["Succeeded"])
      const unknown = yield* Stream.runCollect(comfy("WatchPrompt", { promptId: promptIdOf("nope") })).pipe(Effect.flip)
      assert.instanceOf(unknown, ComfyError.PromptNotFound)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with PromptNotFound once the prompt leaves the queue without running, as a run does", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { comfy: other } = yield* cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      const watch = yield* inBackground(other("WatchPrompt", { promptId }))
      yield* Queue.take(watch)
      yield* other("CancelQueued", { promptIds: [promptId] })
      const missing = new ComfyError.PromptNotFound({ promptId })
      // The watch checks on a queue change, since its prompt sends it no events.
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(watch)), missing)
      // The run, which gets its prompt's events, checks once 5 seconds pass without news.
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), missing)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("QueueStatus", (it) => {
  it.effect("sends the queue now and again when it changes", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const queues = yield* Queue.unbounded<ComfySchema.Queue>()
      yield* comfy("QueueStatus").pipe(
        Stream.runForEach((queue) => Queue.offer(queues, queue)),
        Effect.forkScoped
      )
      const [now] = yield* Queue.takeN(queues, 1)
      assert.deepStrictEqual(now, { running: [], pending: [] })
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const [next] = yield* Queue.takeN(queues, 1)
      assert.deepStrictEqual(next, { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )

  it.effect("reads the queue while its socket is down, until ComfyUI has not answered for 30 seconds", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const fake = yield* FakeComfy.Fake
      const network = yield* cuttable
      const queues = yield* inBackground(network.comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      yield* network.reach({ http: "passes", sockets: false })
      yield* fake.dropSockets
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
      yield* network.reach(down)
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(queues)),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
    }).pipe(Effect.scoped)
  )
})

const remote = (token: typeof FakeComfy.token | undefined) =>
  Layer.build(Layer.unwrap(Effect.map(FakeComfy.hostUrl, (url) => ComfyClient.layerRemote({ url, token })))).pipe(
    Effect.map((context) => Context.get(context, ComfyClient.ComfyClient))
  )

// Two procedures as 0.0.4 has them: its `Events` knows only these cases.
const known = ComfyEvents.ServerEvent.cases
const RpcsOf004 = RpcGroup.make(
  ComfyRpcs.GetSystemStats,
  Rpc.make("Events", {
    payload: ComfyRpcs.Events.payloadSchema,
    success: Schema.Union([
      known.Connected,
      known.Status,
      known.ExecutionStart,
      known.ExecutionCached,
      known.Executing,
      known.Progress,
      known.ProgressState,
      known.Preview,
      known.Executed,
      known.ExecutionSuccess,
      known.ExecutionError,
      known.ExecutionBlocked,
      known.ExecutionInterrupted,
      known.Logs
    ]),
    error: ComfyError.ComfyRequestError,
    stream: true
  })
)

// `remote`, built as if no `HttpClient` were provided.
const remoteWithoutHttpClient = (token: typeof FakeComfy.token | undefined) =>
  Effect.updateContext(
    remote(token),
    (
      context: Context.Context<
        HttpClient.HttpClient | HttpServer.HttpServer | Scope.Scope | Socket.WebSocketConstructor
      >
    ) => Context.omit(HttpClient.HttpClient)(context)
  )

// A client of the host at `url` whose RPC sockets the test can close, as when
// the network between them drops. It connects again for the calls after.
const remoteToCut = (url: string, hooks?: RpcClient.ConnectionHooks["Service"]) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    const sockets = MutableRef.make<ReadonlyArray<Socket.WebSocketLike>>([])
    const context = yield* Layer.build(
      ComfyClient.layerRemote({ url, token: FakeComfy.token }).pipe(
        Layer.provide(hooks === undefined ? Layer.empty : Layer.succeed(RpcClient.ConnectionHooks, hooks)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor, (address, options) => {
            const socket = webSocket(address, options)
            MutableRef.update(sockets, (all) => [...all, socket])
            return socket
          })
        )
      )
    )
    return {
      comfy: Context.get(context, ComfyClient.ComfyClient),
      cut: Effect.sync(() => {
        for (const socket of MutableRef.get(sockets)) {
          socket.close(4000, "cut")
        }
      })
    }
  })

// A client of ComfyUI in this process, beside the host.
const directClient = Effect.gen(function* () {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  return Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
})

// A client over HTTP of a host with `protocol: "http"` calling ComfyUI through `connection`.
const remoteHttp = <E, R>(connection: Layer.Layer<ComfyConnection.ComfyConnection, E, R>) =>
  Effect.gen(function* () {
    const host = yield* Layer.build(hostThrough(connection, { protocol: "http" }))
    const url = String.replace(yield* Effect.provide(FakeComfy.hostUrl, host), /^ws/, "http")
    const context = yield* Layer.build(ComfyClient.layerRemoteHttp({ url, token: FakeComfy.token }))
    return Context.get(context, ComfyClient.ComfyClient)
  })

layer(FakeComfyNode, { buildPerTest: true })("ComfyHost", (it) => {
  it.effect("serves the procedures and streams to a remote client with the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const stats = yield* comfy("GetSystemStats")
      assert.strictEqual(stats.system.os, "posix")
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const preview = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Preview(event))
      assert.isTrue(Option.isSome(preview))
      if (Option.isSome(preview)) {
        assert.deepStrictEqual(preview.value.image, FakeComfy.previewBytes)
      }
      assert.strictEqual(tags(events).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("refuses calls without the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(undefined)
      const exit = yield* Effect.exit(comfy("GetSystemStats"))
      assert.isTrue(Exit.isFailure(exit))
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.deepStrictEqual(
        error,
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("hands a stream over as a queue when asked, its errors mapped as a stream's are", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const events = yield* comfy("Run", { workflow: workflow("KSampler") }, { asQueue: true })
      assert.strictEqual(tags(yield* Queue.collect(events)).at(-1), "Succeeded")
      const refused = yield* (yield* remote(undefined))("QueueStatus", undefined, { asQueue: true })
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(refused)),
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("refuses a wrong token without repeating it in the error", () =>
    Effect.gen(function* () {
      const wrong = "wrong-token-7f3a91"
      const comfy = yield* remote(Redacted.make(wrong))
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.instanceOf(error.reason, ComfyError.ErrorStatus)
      assert.strictEqual(error.status, 401)
      for (const text of [error.message, Formatter.format(error), Cause.pretty(Cause.fail(error))]) {
        assert.isFalse(String.includes(text, wrong), text)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("cannot tell a refused token from a host that is down without an HttpClient", () =>
    Effect.gen(function* () {
      const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      for (const token of [undefined, Redacted.make("wrong")]) {
        const comfy = yield* remoteWithoutHttpClient(token)
        assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("asks the host why its socket failed to open at most once every five seconds", () =>
    Effect.gen(function* () {
      const tries = MutableRef.make(0)
      const asked = MutableRef.make(0)
      const context = yield* Layer.build(
        ComfyClient.layerRemote({ url: "ws://host.invalid/rpc" }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, () => {
              MutableRef.increment(tries)
              return refusedSocket
            }),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.sync(() => {
                  MutableRef.increment(asked)
                  return HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))
                })
              )
            )
          ])
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const refused = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
      })
      // The client opens its socket as it starts, and tries again and again.
      for (let second = 0; second < 4; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.isAbove(MutableRef.get(tries), 3)
      assert.strictEqual(MutableRef.get(asked), 1)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), refused)
      for (let second = 0; second < 4; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.strictEqual(MutableRef.get(asked), 2)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), refused)
    }).pipe(Effect.scoped)
  )

  it.effect("asks why a socket failed at the socket's own URL, following no redirect", () =>
    Effect.gen(function* () {
      const asked: Array<{ readonly url: string; readonly init: globalThis.RequestInit | undefined }> = []
      // The app's client follows redirects itself, and its `/rpc` sends it to
      // a path that answers 401: that is not the host refusing the socket.
      const redirecting = HttpClient.make((request, url, _signal, fiber) =>
        Effect.sync(() => {
          asked.push({ url: url.href, init: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit) })
          return HttpClientResponse.fromWeb(
            request,
            url.pathname === "/rpc"
              ? new Response(null, { status: 302, headers: { location: "/elsewhere" } })
              : new Response(null, { status: 401 })
          )
        })
      )
      const context = yield* Layer.build(
        ComfyClient.layerRemote({ url: "WS://host.invalid/rpc" }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, () => refusedSocket),
            Layer.succeed(HttpClient.HttpClient, HttpClient.followRedirects(redirecting)),
            Layer.succeed(FetchHttpClient.RequestInit, { credentials: "include" })
          ])
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      // The client opens its socket as it starts.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("GetSystemStats")),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      // An upper-case scheme is still a WebSocket's, asked over HTTP.
      assert.deepStrictEqual(Array.map(asked, (entry) => entry.url).slice(0, 2), [
        "http://host.invalid/rpc",
        "http://host.invalid/elsewhere"
      ])
      // `fetch` is told not to follow one, keeping the app's own options.
      assert.deepStrictEqual(asked[0]?.init, { credentials: "include", redirect: "manual" })
    }).pipe(Effect.scoped)
  )

  it.effect("tells a refused Origin from a refused token, over HTTP and over the WebSocket", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const origin = { origin: "https://elsewhere.example" }
      const refused = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({
          status: 403,
          message: "The ComfyUI host refused the request's Origin, or a proxy in front of it refused the request"
        })
      })
      const httpHost = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { protocol: "http" })
      )
      const httpUrl = String.replace(yield* Effect.provide(FakeComfy.hostUrl, httpHost), /^ws/, "http")
      const overHttp = yield* Layer.build(
        ComfyClient.layerRemoteHttp({ url: httpUrl, token: FakeComfy.token, headers: origin })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Context.get(overHttp, ComfyClient.ComfyClient)("GetSystemStats")),
        refused
      )
      const overSocket = yield* Layer.build(
        ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token, headers: origin })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Context.get(overSocket, ComfyClient.ComfyClient)("GetSystemStats")),
        refused
      )
    }).pipe(Effect.scoped)
  )

  it.effect("fails a call with ComfyUnreachable when no host answers, and a stream too", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(ComfyClient.layerRemote({ url: "ws://127.0.0.1:1/rpc" }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      assert.deepStrictEqual(yield* Effect.flip(Stream.runDrain(comfy("QueueStatus"))), unreachable)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps ComfyUI's error text in process but does not pass it through the host", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const direct = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
      const missing = { source: fromGallery("nope") }
      const local = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(direct("DescribeTemplate", missing)))
      assert.strictEqual(local.body, "{}")
      const hosted = yield* remote(FakeComfy.token)
      const error = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(hosted("DescribeTemplate", missing)))
      assert.strictEqual(error.status, 404)
      assert.isUndefined(error.body)
    }).pipe(Effect.scoped)
  )

  it.effect("ends the Events of a 0.0.4 client at the first event it does not know, and none of its other calls", () =>
    Effect.gen(function* () {
      const protocol = yield* Layer.build(
        socketProtocolLayer({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })
      )
      const old = yield* Effect.provide(RpcClient.make(RpcsOf004, { flatten: true }), protocol)
      const seen = yield* Ref.make<ReadonlyArray<ComfyEvents.ServerEvent>>([])
      const exit = yield* Effect.exit(
        Stream.runForEach(old("Events", {}), (event) => Ref.update(seen, (events) => Array.append(events, event)))
      )
      // `FeatureFlags` comes next.
      assert.deepStrictEqual(yield* Ref.get(seen), [known.Connected.make({}), known.Status.make({ queueRemaining: 0 })])
      assert.isTrue(Exit.hasDies(exit))
      yield* old("GetSystemStats", undefined)
    }).pipe(Effect.scoped)
  )

  it.effect("gives each caller of a host the events and the text of the others' prompts", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const promptId = ComfySchema.PromptId.make("0567f599-f1a1-44ea-908c-6ceae6fa08b1")
      const { ChatOutput, ExecutionStart, ProgressText } = ComfyEvents.ServerEvent.cases
      const listener = yield* remote(FakeComfy.token)
      const listening = yield* Deferred.make<void>()
      const heard = yield* listener("Events", {}).pipe(
        Stream.tap(() => Deferred.succeed(listening, undefined)),
        Stream.takeUntil((event) => ComfyEvents.ServerEvent.guards.ChatOutput(event)),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* Deferred.await(listening)

      const runner = yield* remote(FakeComfy.token)
      yield* Stream.runDrain(runner("Run", { workflow: workflow("KSampler"), promptId }))
      yield* fake.sendProgressText("9", "Dear Alice,", promptId)
      const message = { kind: "assistant", text: "Dear Alice, no.", replacements: [] } as const
      yield* fake.send("chat.output", {
        ...message,
        prompt_id: promptId,
        node_id: "9",
        message_id: "m1",
        media_tags: []
      })

      const events = yield* Fiber.join(heard)
      assert.deepInclude(events, ExecutionStart.make({ promptId }))
      assert.deepInclude(events, ProgressText.make({ promptId, nodeId: "9", text: "Dear Alice," }))
      assert.deepInclude(
        events,
        ChatOutput.make({ promptId, nodeId: "9", message: { ...message, messageId: "m1", mediaTags: [] } })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a traceback a custom node sends in process but drops it through the host", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const traceback = ['  File "/home/alice/ComfyUI/custom_nodes/x.py", line 3, in run\n']
      const sent = { node: "3", error: "boom", traceback, causes: [{ kind: "lookup", traceback }] }
      // What a client's `Events` gives of the message.
      const received = <E, R>(clientLayer: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
        Effect.gen(function* () {
          const comfy = Context.get(yield* Layer.build(clientLayer), ComfyClient.ComfyClient)
          const others = Stream.filter(comfy("Events", {}), (event) => ComfyEvents.ServerEvent.guards.Other(event))
          return yield* Effect.raceFirst(
            Stream.runHead(others),
            Effect.andThen(
              Effect.repeat(fake.send("x.failed", sent), Schedule.spaced("20 millis")).pipe(TestClock.withLive),
              Effect.never
            )
          )
        })
      const { Other } = ComfyEvents.ServerEvent.cases
      assert.deepStrictEqual(
        yield* received(ComfyClient.layer({ baseUrl })),
        Option.some(Other.make({ type: "x.failed", data: sent }))
      )
      assert.deepStrictEqual(
        yield* received(ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })),
        Option.some(Other.make({ type: "x.failed", data: { node: "3", error: "boom", causes: [{ kind: "lookup" }] } }))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps validation tracebacks in process but drops them through the host", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const traceback = ['  File "/srv/comfyui/nodes.py", line 42, in validate\n']
      // As ComfyUI sends it, with a traceback where ComfyUI puts one, and one
      // a custom node might put under a key of its own.
      const tracedErrors = {
        "4": {
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extra_info: {
                input_name: "ckpt_name",
                exception_type: "ValueError",
                traceback,
                linked_node: ["2", 0],
                cause: { kind: "lookup", traceback }
              }
            }
          ],
          dependent_outputs: ["9"],
          class_type: "CheckpointLoaderSimple"
        }
      }
      const tracedReport: ComfySchema.NodeErrors = {
        "4": {
          classType: "CheckpointLoaderSimple",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extraInfo: {
                inputName: "ckpt_name",
                exceptionType: "ValueError",
                traceback,
                linked_node: ["2", 0],
                cause: { kind: "lookup", traceback }
              }
            }
          ]
        }
      }
      const strippedReport: ComfySchema.NodeErrors = {
        "4": {
          classType: "CheckpointLoaderSimple",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extraInfo: {
                inputName: "ckpt_name",
                exceptionType: "ValueError",
                linked_node: ["2", 0],
                cause: { kind: "lookup" }
              }
            }
          ]
        }
      }
      const Accepted = Schema.Struct({ prompt_id: Schema.String, number: Schema.Finite })
      const withTracebacks = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.method !== "POST" || new URL(request.url).pathname !== "/api/prompt") {
            return yield* http.execute(request)
          }
          const body = request.body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(request.body.body) : ""
          if (String.includes(body, "TracedReject")) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json(
                {
                  error: {
                    type: "prompt_outputs_failed_validation",
                    message: "Prompt outputs failed validation",
                    details: null,
                    extra_info: { exception_type: "ValueError", traceback }
                  },
                  node_errors: tracedErrors
                },
                { status: 400 }
              )
            )
          }
          const response = yield* http.execute(request)
          const accepted = yield* HttpClientResponse.schemaBodyJson(Accepted)(response).pipe(Effect.orDie)
          return HttpClientResponse.fromWeb(request, Response.json({ ...accepted, node_errors: tracedErrors }))
        })
      )
      const direct = Context.get(
        yield* Layer.build(
          ComfyClient.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withTracebacks)))
        ),
        ComfyClient.ComfyClient
      )
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withTracebacks)))
        )
      )
      const hosted = (yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))).comfy

      // 400 PromptValidationError (also covers `details: null` decoding as undefined).
      const localRejected = expectError(
        ComfyError.PromptValidationError,
        yield* Effect.flip(direct("QueuePrompt", { workflow: workflow("TracedReject") }))
      )
      assert.isUndefined(localRejected.details)
      assert.deepStrictEqual(localRejected.extraInfo, { exceptionType: "ValueError", traceback })
      assert.deepStrictEqual(localRejected.nodeErrors, tracedReport)
      const hostedRejected = expectError(
        ComfyError.PromptValidationError,
        yield* Effect.flip(hosted("QueuePrompt", { workflow: workflow("TracedReject") }))
      )
      assert.isUndefined(hostedRejected.details)
      assert.deepStrictEqual(hostedRejected.extraInfo, { exceptionType: "ValueError" })
      assert.deepStrictEqual(hostedRejected.nodeErrors, strippedReport)

      // 200 partial-output Queued from QueuePrompt.
      const localQueued = yield* direct("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(localQueued.nodeErrors, tracedReport)
      const hostedQueued = yield* hosted("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(hostedQueued.nodeErrors, strippedReport)

      // 200 partial-output RunEvent.Queued from Run.
      const [localFirst] = yield* Stream.runCollect(Stream.take(direct("Run", { workflow: workflow("KSampler") }), 1))
      assert.deepStrictEqual(
        ComfySchema.RunEvent.guards.Queued(localFirst) ? localFirst.nodeErrors : undefined,
        tracedReport
      )
      const [hostedFirst] = yield* Stream.runCollect(Stream.take(hosted("Run", { workflow: workflow("KSampler") }), 1))
      assert.deepStrictEqual(
        ComfySchema.RunEvent.guards.Queued(hostedFirst) ? hostedFirst.nodeErrors : undefined,
        strippedReport
      )
    }).pipe(Effect.scoped)
  )

  it.effect("ComfyClient.layer calls ComfyUI directly", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(ComfyClient.layer({ baseUrl }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run whose caller's socket drops, for a run with its id to follow", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e01")
      const first = yield* remoteToCut(yield* FakeComfy.hostUrl)
      const events = yield* inBackground(first.comfy("Run", { workflow: workflow("Busy"), promptId }))
      yield* Effect.repeat(Queue.take(events), { until: (event) => ComfySchema.RunEvent.guards.Started(event) })
      yield* first.cut
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(events)),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      const comfy = yield* remote(FakeComfy.token)
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(tags([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run whose host goes silent, for a run with its id to follow", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e03")
      const network = yield* cuttableSockets
      const opened = yield* Queue.unbounded<string>()
      const { comfy } = yield* Effect.provideService(
        remoteToCut(yield* FakeComfy.hostUrl, {
          onConnect: Queue.offer(opened, "opened"),
          onDisconnect: Effect.void
        }),
        Socket.WebSocketConstructor,
        network.constructor
      )
      yield* Queue.take(opened)
      const events = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      yield* Effect.repeat(Queue.take(events), { until: (event) => ComfySchema.RunEvent.guards.Started(event) })
      yield* network.cutOff
      const lost = yield* Effect.forkChild(Effect.flip(Queue.collect(events)))
      yield* TestClock.adjust("35 seconds")
      assert.deepStrictEqual(
        yield* Fiber.join(lost),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      // The client opens another socket by itself.
      yield* TestClock.adjust("1 second")
      yield* Queue.take(opened)
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(tags([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run its caller stops, though the caller has its id", () =>
    Effect.gen(function* () {
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e02")
      const comfy = yield* remote(FakeComfy.token)
      yield* Stream.runDrain(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
      assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a call that dies from ending the caller's other calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, diesOn("/api/embeddings", http)))
          )
        )
      )
      const caller = yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))
      const queues = yield* inBackground(caller.comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      const exit = yield* Effect.exit(caller.comfy("ListEmbeddings"))
      assert.deepStrictEqual(Exit.findDefect(exit), Result.succeed("Internal error"))
      const queued = yield* caller.comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )

  it.effect("runs RpcClient's connection hooks as a remote client's socket to the host connects and drops", () =>
    Effect.gen(function* () {
      const calls = yield* Queue.unbounded<string>()
      const caller = yield* remoteToCut(yield* FakeComfy.hostUrl, {
        onConnect: Queue.offer(calls, "connect"),
        onDisconnect: Queue.offer(calls, "disconnect")
      })
      yield* caller.comfy("GetSystemStats")
      assert.strictEqual(yield* Queue.take(calls), "connect")
      yield* caller.cut
      assert.strictEqual(yield* Queue.take(calls), "disconnect")
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run whose caller's socket drops before the caller has its id", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const reached = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, but the host never gets the answer.
      const holdsQueued = gate(
        http,
        () =>
          ({ method, path }) =>
            method === "POST" && path === "/api/prompt"
              ? { answersAfter: Effect.andThen(Deferred.succeed(reached, undefined), Effect.never) }
              : "passes",
        MutableRef.make<ReadonlyArray<string>>([])
      )
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, holdsQueued)))
        )
      )
      const caller = yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))
      const events = yield* inBackground(caller.comfy("Run", { workflow: workflow("Busy") }))
      yield* Deferred.await(reached)
      yield* caller.cut
      assert.isTrue(Exit.isFailure(yield* Effect.exit(Queue.collect(events))))
      const [promptId] = yield* postedIds
      assert.isDefined(promptId)
      if (promptId !== undefined) {
        const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
      }
    }).pipe(Effect.scoped)
  )
  it.effect("leaves the prompt of a run with its id over HTTP when the caller stops it", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e03")
      const comfy = yield* remoteHttp(Layer.succeed(ComfyConnection.ComfyConnection, connection))
      yield* Stream.runDrain(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(tags([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run over HTTP that the caller stops before it has the id", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const reached = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, but the host never gets the answer.
      const holdsQueued = gate(
        http,
        () =>
          ({ method, path }) =>
            method === "POST" && path === "/api/prompt"
              ? { answersAfter: Effect.andThen(Deferred.succeed(reached, undefined), Effect.never) }
              : "passes",
        MutableRef.make<ReadonlyArray<string>>([])
      )
      const comfy = yield* remoteHttp(
        ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, holdsQueued)))
      )
      const running = yield* Effect.forkScoped(Stream.runDrain(comfy("Run", { workflow: workflow("Busy") })))
      yield* Deferred.await(reached)
      yield* Fiber.interrupt(running)
      const [promptId] = yield* postedIds
      assert.isDefined(promptId)
      if (promptId !== undefined) {
        const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
      }
    }).pipe(Effect.scoped)
  )
})

const PostedPrompt = Schema.Struct({
  prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode),
  partial_execution_targets: Schema.optional(Schema.Array(Schema.String))
})

// The body of the last prompt posted.
const lastPrompt = Effect.flatMap(posted("/prompt"), (bodies) =>
  Effect.orDie(Schema.decodeUnknownEffect(PostedPrompt)(bodies.at(-1)))
)

const inline = (source: ApiWorkflow.ApiWorkflow) => ComfySchema.TemplateSource.cases.Inline.make({ workflow: source })

// `http` with LoadImage listing the images `images` holds when it is asked,
// and `asked` counting how often it is.
const listing = (
  images: MutableRef.MutableRef<ReadonlyArray<string>>,
  asked: MutableRef.MutableRef<number>,
  http: HttpClient.HttpClient
): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    new URL(request.url).pathname === "/api/object_info/LoadImage"
      ? Effect.sync(() => {
          MutableRef.update(asked, (times) => times + 1)
          const LoadImage = {
            name: "LoadImage",
            display_name: "Load Image",
            category: "image",
            python_module: "nodes",
            output_node: false,
            input: { required: { image: [MutableRef.get(images), { image_upload: true }] } },
            input_order: { required: ["image"] },
            output: ["IMAGE", "MASK"],
            output_is_list: [false, false],
            output_name: ["IMAGE", "MASK"]
          }
          return HttpClientResponse.fromWeb(request, Response.json({ LoadImage }))
        })
      : http.execute(request)
  )

const editorWithAddedNode = (widgets: ReadonlyArray<unknown>) => ({
  version: 0.4,
  nodes: [
    {
      id: 1,
      type: "AddedNode",
      inputs: [],
      outputs: [{ name: "IMAGE", type: "IMAGE", links: [1] }],
      widgets_values: widgets
    },
    {
      id: 2,
      type: "SaveImage",
      inputs: [{ name: "images", type: "IMAGE", link: 1 }],
      outputs: [],
      widgets_values: ["out"]
    }
  ],
  links: [[1, 1, 0, 2, 0, "IMAGE"]]
})

const problemsOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.flip(effect), (error) => expectError(Template.TemplateInvalid, error).problems)

layer(Env, { buildPerTest: true })("DescribeTemplate", (it) => {
  it.effect("lists the parameters and outputs, fetching each class once a minute, and again after a reconnect", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { classRequests } = yield* FakeComfy.Fake
      const description = yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual(description.parameters.length, 13)
      assert.deepStrictEqual(description.outputs, [{ nodeId: "9", classType: "SaveImage", title: "Save Image" }])
      yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual((yield* classRequests).length, 6)

      yield* TestClock.adjust("1 minute")
      yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual((yield* classRequests).length, 12)

      yield* (yield* ComfyConnection.ComfyConnection).events
      // Whatever asks about a class first.
      yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })
      yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      assert.strictEqual((yield* classRequests).length, 19)
    }).pipe(Effect.scoped)
  )

  it.effect("gives what Template.outputNodes reads, to find a run's images by their node's title", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const description = yield* comfy("DescribeTemplate", { source: inline(txt2img) })
      const [nodeId] = yield* Template.outputNodes(description, ["Save Image"])
      assert.strictEqual(nodeId, "9")
      const outputs = yield* ComfySchema.outputsOf(comfy("RunTemplate", { source: inline(txt2img) }))
      assert.strictEqual(ComfySchema.imagesOf(outputs, { nodeId }).length, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("reports classes the server does not have with the other problems", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const problems = yield* problemsOf(
        comfy("DescribeTemplate", {
          source: inline({ ...txt2img, "10": { class_type: "UpscaleModelLoader", inputs: {} } }),
          settings: { params: { prompt: { input: "Prompt.text" } } }
        })
      )
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownNodeClass", nodeId: "10", classType: "UpscaleModelLoader" },
        { _tag: "UnknownName", name: "Prompt.text", closest: [] }
      ])
    }).pipe(Effect.scoped)
  )
  it.effect("checks a workflow built with Graph like any other, ranges and server files included", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const built = Graph.build((graph) => {
        const photo = graph.add(Nodes.LoadImage, { image: "bird.png" }, { title: "Photo" })
        const scaled = graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 100 })
        graph.add(Nodes.SaveImage, { images: scaled, filename_prefix: "big" })
      })
      const problems = yield* problemsOf(comfy("DescribeTemplate", { source: inline(built) }))
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Template.describeProblem(problem)),
        [
          '"1.image" (1.image) is "bird.png", which is not one of the server\'s choices for it. Use one of its choices: "cat.png" or "dog.png".',
          '"2.scale_by" (2.scale_by): Expected a value less than or equal to 8. Give it a value the input takes.'
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("does not check the file an input holds when one will be uploaded for it, as RunTemplate does not", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const built = Graph.build((graph) => {
        const photo = graph.add(Nodes.LoadImage, { image: "bird.png" }, { title: "Photo" })
        graph.add(Nodes.SaveImage, { images: photo.IMAGE, filename_prefix: "copy" })
      })
      const description = yield* comfy("DescribeTemplate", { source: inline(built), uploading: ["Photo.image"] })
      assert.include(
        Array.map(description.parameters, (parameter) => parameter.address),
        "1.image"
      )
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("RunTemplate", (it) => {
  it.effect("sets values by name, then runs the workflow as Run does", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const events = yield* Stream.runCollect(
        comfy("RunTemplate", {
          source: inline(txt2img),
          settings: { params: { prompt: { input: "Positive.text" } } },
          params: { prompt: "a dog", "KSampler.steps": 12 }
        })
      )
      assert.strictEqual(tags(events).at(-1), "Succeeded")
      const { partial_execution_targets, prompt } = yield* lastPrompt
      assert.strictEqual(prompt["6"]?.inputs["text"], "a dog")
      assert.strictEqual(prompt["3"]?.inputs["steps"], 12)
      assert.strictEqual(prompt["3"]?.inputs["seed"], 156680208700286)
      assert.isUndefined(partial_execution_targets)
    }).pipe(Effect.scoped)
  )

  it.effect("draws a seed the workflow leaves out when asked to randomize seeds", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const sampler = {
        class_type: "KSampler",
        inputs: {
          steps: 20,
          cfg: 8,
          sampler_name: "euler",
          scheduler: "normal",
          denoise: 1,
          model: ["4", 0],
          positive: ["6", 0],
          negative: ["7", 0],
          latent_image: ["5", 0]
        }
      }
      const source = inline({ ...txt2img, "3": sampler })
      const problems = yield* problemsOf(Stream.runDrain(comfy("RunTemplate", { source })))
      assert.deepStrictEqual(problems, [{ _tag: "MissingValue", address: "3.seed" }])
      yield* Stream.runDrain(comfy("RunTemplate", { source, randomizeSeeds: true }))
      assert.isTrue(Number.isSafeInteger((yield* lastPrompt).prompt["3"]?.inputs["seed"]))
    }).pipe(Effect.scoped)
  )

  it.effect("runs only the outputs asked for, by title or id", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(upscale), outputs: ["Big", "4"] }))
      assert.deepStrictEqual((yield* lastPrompt).partial_execution_targets, ["3", "4"])
      const problems = yield* problemsOf(
        Stream.runDrain(comfy("RunTemplate", { source: inline(upscale), outputs: ["Upscale"] }))
      )
      assert.deepStrictEqual(problems, [{ _tag: "UnknownOutput", name: "Upscale", closest: [] }])
    }).pipe(Effect.scoped)
  )

  it.effect("uploads files for inputs that take them, and sets the names the server gives", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const bytes = new Uint8Array([1, 2, 3])
      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: inline(upscale),
          uploads: { "Photo.image": { filename: "new.png", bytes } }
        })
      )
      assert.strictEqual((yield* lastPrompt).prompt["1"]?.inputs["image"], "new.png")
      assert.include(yield* lastUpload, 'filename="new.png"')
    }).pipe(Effect.scoped)
  )

  it.effect("reports the workflow it queued when asked to", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const payload = {
        source: inline(upscale),
        uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } }
      }
      const queued = (withWorkflow: boolean | undefined) =>
        Effect.map(Stream.runCollect(comfy("RunTemplate", { ...payload, withWorkflow })), (events) =>
          Array.filter(events, (event) => ComfySchema.RunEvent.guards.Queued(event))
        )
      const [reported] = yield* queued(true)
      assert.deepStrictEqual(reported?.workflow, (yield* lastPrompt).prompt)
      const [silent] = yield* queued(undefined)
      assert.isFalse(Predicate.hasProperty(silent, "workflow"))
    }).pipe(Effect.scoped)
  )

  it.effect("runs a workflow whose image the server lacks when a file is uploaded for it", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      // Saved on another server, which had bird.png.
      const elsewhere = {
        ...upscale,
        "1": { class_type: "LoadImage", inputs: { image: "bird.png" }, _meta: { title: "Photo" } }
      }
      const problems = yield* problemsOf(Stream.runDrain(comfy("RunTemplate", { source: inline(elsewhere) })))
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Template.Problem.guards.UnknownChoice(problem) && problem.address),
        ["1.image"]
      )
      const events = yield* Stream.runCollect(
        comfy("RunTemplate", {
          source: inline(elsewhere),
          uploads: { "Photo.image": { filename: "bird.png", bytes: new Uint8Array([1, 2, 3]) } }
        })
      )
      assert.strictEqual(tags(events).at(-1), "Succeeded")
      assert.strictEqual((yield* lastPrompt).prompt["1"]?.inputs["image"], "bird.png")
    }).pipe(Effect.scoped)
  )

  it.effect("checks a value the kept classes lack once more, against the classes the server has now", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const images = MutableRef.make<ReadonlyArray<string>>(["cat.png"])
      const asked = MutableRef.make(0)
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(
            ComfyConnection.layer({ baseUrl }).pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, listing(images, asked, yield* HttpClient.HttpClient)))
            )
          )
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      // Connected first, so that the run's socket is no reconnect that drops
      // the kept classes.
      yield* Context.get(context, ComfyConnection.ComfyConnection).events
      yield* comfy("DescribeTemplate", { source: inline(upscale) })
      // Images are uploaded, through another client say, while the server runs.
      MutableRef.set(images, ["cat.png", "dog.png"])
      const elsewhere = {
        ...upscale,
        "1": { class_type: "LoadImage", inputs: { image: "dog.png" }, _meta: { title: "Photo" } }
      }
      yield* comfy("DescribeTemplate", { source: inline(elsewhere) })
      assert.strictEqual(MutableRef.get(asked), 2)
      // On the server too, so ComfyUI finds the file the run loads.
      yield* comfy("UploadImage", { image: new Uint8Array([1, 2, 3]), filename: "bird.png" })
      MutableRef.set(images, ["cat.png", "dog.png", "bird.png"])
      const events = yield* Stream.runCollect(
        comfy("RunTemplate", { source: inline(upscale), params: { "Photo.image": "bird.png" } })
      )
      assert.strictEqual(tags(events).at(-1), "Succeeded")
      assert.strictEqual((yield* lastPrompt).prompt["1"]?.inputs["image"], "bird.png")
      assert.strictEqual(MutableRef.get(asked), 3)

      // An image the server does not have either is refused after one more look.
      const problems = yield* problemsOf(
        Stream.runDrain(comfy("RunTemplate", { source: inline(upscale), params: { "Photo.image": "fish.png" } }))
      )
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Template.Problem.guards.UnknownChoice(problem) && problem.value),
        ["fish.png"]
      )
      assert.strictEqual(MutableRef.get(asked), 4)
    }).pipe(Effect.scoped)
  )

  it.effect("fetches only the failing class again when a template check finds an unknown choice", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const images = MutableRef.make<ReadonlyArray<string>>(["cat.png"])
      const asked = MutableRef.make(0)
      const fetched = MutableRef.make<ReadonlyArray<string>>([])
      const wrapped = listing(images, asked, yield* HttpClient.HttpClient)
      const spy = HttpClient.make((request) => {
        const path = new URL(request.url).pathname
        if (String.startsWith(path, "/api/object_info/")) {
          MutableRef.update(fetched, (all) => [...all, String.slice(path, "/api/object_info/".length)])
        }
        return wrapped.execute(request)
      })
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(
            ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, spy)))
          )
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      yield* Context.get(context, ComfyConnection.ComfyConnection).events
      yield* comfy("DescribeTemplate", { source: inline(upscale) })
      assert.deepStrictEqual(Array.sort(MutableRef.get(fetched), Order.String), [
        "ImageScaleBy",
        "LoadImage",
        "SaveImage"
      ])
      MutableRef.set(fetched, [])
      MutableRef.set(images, ["cat.png", "dog.png"])
      const elsewhere = {
        ...upscale,
        "1": { class_type: "LoadImage", inputs: { image: "dog.png" }, _meta: { title: "Photo" } }
      }
      yield* comfy("DescribeTemplate", { source: inline(elsewhere) })
      assert.deepStrictEqual(MutableRef.get(fetched), ["LoadImage"])
    }).pipe(Effect.scoped)
  )

  it.effect(
    "counts a class whose definition fails as missing, which the list of all classes tells from other failures",
    () =>
      Effect.gen(function* () {
        const { baseUrl } = yield* ComfyConnection.ComfyConnection
        const http = yield* HttpClient.HttpClient
        const lists = MutableRef.make(0)
        const failing = HttpClient.make((request) => {
          const path = new URL(request.url).pathname
          if (path === "/api/object_info") {
            MutableRef.update(lists, (times) => times + 1)
            // It has no BrokenNode, and something in it cannot be read.
            const all = Response.json({ ...objectInfo, Unreadable: {} })
            return Effect.succeed(HttpClientResponse.fromWeb(request, all))
          }
          return Array.contains(["/api/object_info/BrokenNode", "/api/object_info/ImageScaleBy"], path)
            ? Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response("Server got itself in trouble", { status: 500 }))
              )
            : http.execute(request)
        })
        const context = yield* Layer.build(
          Layer.fresh(ComfyClient.layerFromConnection).pipe(
            Layer.provideMerge(
              ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, failing)))
            )
          )
        )
        const comfy = Context.get(context, ComfyClient.ComfyClient)
        const broken = inline({ "1": { class_type: "BrokenNode", inputs: {} } })
        const problems = problemsOf(comfy("DescribeTemplate", { source: broken }))
        const missing = Template.Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "BrokenNode" })
        const definition = comfy("GetObjectInfo", { nodeClass: "BrokenNode" })
        assert.deepStrictEqual(yield* definition, {})
        assert.deepStrictEqual(yield* problems, [missing])
        assert.deepStrictEqual(yield* problems, [missing])
        assert.strictEqual(MutableRef.get(lists), 1)

        const passing = yield* Effect.all([
          Effect.flip(comfy("GetObjectInfo", { nodeClass: "ImageScaleBy" })),
          Effect.flip(comfy("DescribeTemplate", { source: inline(upscale) }))
        ])
        assert.deepStrictEqual(
          Array.map(passing, (error) => expectError(ComfyError.ComfyRequestError, error).status),
          [500, 500]
        )

        // The server can have other classes after a reconnect.
        yield* Context.get(context, ComfyConnection.ComfyConnection).events
        assert.deepStrictEqual(yield* definition, {})
        assert.deepStrictEqual(yield* problems, [missing])
        assert.strictEqual(MutableRef.get(lists), 2)
      }).pipe(Effect.scoped)
  )

  it.effect("fetches a missing or updated class again when converting an editor workflow", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const stage = MutableRef.make<"missing" | "oneWidget" | "twoWidgets">("missing")
      const fetched = MutableRef.make<ReadonlyArray<string>>([])
      const customInfo = HttpClient.make((request) => {
        const path = new URL(request.url).pathname
        if (String.startsWith(path, "/api/object_info/")) {
          MutableRef.update(fetched, (all) => [...all, String.slice(path, "/api/object_info/".length)])
        }
        if (path !== "/api/object_info/AddedNode") {
          return http.execute(request)
        }
        const current = MutableRef.get(stage)
        if (current === "missing") {
          return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({})))
        }
        const required =
          current === "oneWidget"
            ? { label: ["STRING", { default: "hi" }] }
            : { label: ["STRING", { default: "hi" }], count: ["INT", { default: 1 }] }
        const order = current === "oneWidget" ? ["label"] : ["label", "count"]
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              AddedNode: {
                name: "AddedNode",
                display_name: "Added Node",
                category: "custom",
                python_module: "custom",
                output_node: false,
                input: { required },
                input_order: { required: order },
                output: ["IMAGE"],
                output_is_list: [false],
                output_name: ["IMAGE"]
              }
            })
          )
        )
      })
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(
            ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, customInfo)))
          )
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      yield* Context.get(context, ComfyConnection.ComfyConnection).events

      // First try while AddedNode is missing caches Option.none() for AddedNode.
      const missing = expectError(
        EditorWorkflow.ConversionFailed,
        yield* Effect.flip(comfy("DescribeTemplate", { source: inline(editorWithAddedNode(["hi"])) }))
      )
      assert.deepStrictEqual(missing.problems, [{ _tag: "UnknownNodeClass", nodeId: "1", classType: "AddedNode" }])
      assert.deepStrictEqual(
        Array.filter(MutableRef.get(fetched), (name) => name === "SaveImage"),
        ["SaveImage"]
      )

      // AddedNode appears within the 1-minute cache TTL: refresh fetches only AddedNode.
      MutableRef.set(fetched, [])
      MutableRef.set(stage, "oneWidget")
      const described = yield* comfy("DescribeTemplate", { source: inline(editorWithAddedNode(["hi"])) })
      assert.strictEqual(described.outputs.length, 1)
      assert.deepStrictEqual(MutableRef.get(fetched), ["AddedNode"])

      // AddedNode gains a widget within the 1-minute TTL: WidgetsMismatch refreshes only AddedNode.
      MutableRef.set(fetched, [])
      MutableRef.set(stage, "twoWidgets")
      const updated = yield* comfy("DescribeTemplate", { source: inline(editorWithAddedNode(["hi", 3])) })
      assert.isTrue(Array.some(updated.parameters, (parameter) => parameter.address === "1.count"))
      assert.deepStrictEqual(MutableRef.get(fetched), ["AddedNode"])
    }).pipe(Effect.scoped)
  )

  it.effect("uploads nothing again when retried with the id of a prompt ComfyUI has", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const payload = {
        source: inline(upscale),
        uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } },
        promptId: yield* ComfySchema.randomPromptId
      }
      yield* Stream.runDrain(comfy("RunTemplate", payload))
      assert.lengthOf(yield* uploadBodies, 1)
      assert.deepStrictEqual(tags(yield* Stream.runCollect(comfy("RunTemplate", payload))), ["Succeeded"])
      assert.lengthOf(yield* uploadBodies, 1)
      assert.lengthOf(yield* posted("/prompt"), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("checks every value and file before uploading or queueing anything", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const problems = yield* problemsOf(
        Stream.runDrain(
          comfy("RunTemplate", {
            source: inline(upscale),
            params: { "Upscale.scale_by": 100 },
            uploads: {
              "Photo.image": { filename: "a.png", bytes: new Uint8Array([1]) },
              "Upscale.upscale_method": { filename: "b.png", bytes: new Uint8Array([2]) }
            }
          })
        )
      )
      assert.deepStrictEqual(
        Array.map(problems, (problem) => Template.describeProblem(problem)),
        [
          '"Upscale.scale_by" (2.scale_by): Expected a value less than or equal to 8. Give it a value the input takes.',
          '"Upscale.upscale_method" (2.upscale_method) does not take an uploaded file. Upload to an image input, or give this one a value.'
        ]
      )
      assert.deepStrictEqual(yield* uploadBodies, [])
      assert.deepStrictEqual(yield* posted("/prompt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("refuses an incomplete or empty outputs target before uploading or queueing anything", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const partial = {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
        "2": { class_type: "ImageScaleBy", inputs: { upscale_method: "area", scale_by: 2 } },
        "3": {
          class_type: "SaveImage",
          inputs: { images: ["1", 0], filename_prefix: "whole" },
          _meta: { title: "Whole" }
        },
        "4": {
          class_type: "SaveImage",
          inputs: { images: ["2", 0], filename_prefix: "scaled" },
          _meta: { title: "Scaled" }
        }
      }
      const uploads = { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } }
      const incomplete = yield* problemsOf(
        Stream.runDrain(comfy("RunTemplate", { source: inline(partial), outputs: ["Scaled"], uploads }))
      )
      assert.deepStrictEqual(incomplete, [
        { _tag: "MissingInput", nodeId: "2", classType: "ImageScaleBy", input: "image" }
      ])
      assert.deepStrictEqual(yield* uploadBodies, [])
      assert.deepStrictEqual(yield* posted("/prompt"), [])

      const empty = yield* problemsOf(
        Stream.runDrain(comfy("RunTemplate", { source: inline(partial), outputs: [], uploads }))
      )
      assert.deepStrictEqual(empty, [{ _tag: "NoOutputNode" }])
      assert.deepStrictEqual(yield* uploadBodies, [])
      assert.deepStrictEqual(yield* posted("/prompt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("draws from Random only once per seed, with or without uploads", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const draws = MutableRef.make(0)
      const spyRandom: Random.Random = {
        nextIntUnsafe: () => {
          MutableRef.update(draws, (count) => count + 1)
          return 1
        },
        nextDoubleUnsafe: () => {
          const index = MutableRef.getAndUpdate(draws, (count) => count + 1)
          return index === 0 ? 0.25 : 0.75
        }
      }
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(
            ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)))
          ),
          Layer.provide(Layer.succeed(Random.Random, spyRandom))
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)

      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(txt2img), randomizeSeeds: true }))
      assert.strictEqual(MutableRef.get(draws), 1)
      const seedWithoutUploads = (yield* lastPrompt).prompt["3"]?.inputs["seed"]

      MutableRef.set(draws, 0)
      const withImage = {
        ...txt2img,
        "10": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } }
      }
      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: inline(withImage),
          uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } },
          randomizeSeeds: true
        })
      )
      assert.strictEqual(MutableRef.get(draws), 1)
      const postedWithUploads = yield* lastPrompt
      assert.strictEqual(postedWithUploads.prompt["10"]?.inputs["image"], "new.png")
      assert.strictEqual(postedWithUploads.prompt["3"]?.inputs["seed"], seedWithoutUploads)
    }).pipe(Effect.scoped)
  )
})

// An image's mode and samples; none when it is not a PNG the fake reads.
const samplesOf = (bytes: Uint8Array) =>
  Effect.map(Png.decode(bytes), (image) => Option.map(image, (decoded) => [decoded.mode, [...decoded.samples]]))

// What a prompt was posted with beside its workflow.
const valuesIn = ({ nodes }: EditorWorkflow.EditorWorkflow, id: number) =>
  Option.map(
    Array.findFirst(nodes, (node) => node.id === id),
    ({ widgets_values: values }) => values
  )

const ExtraData = Schema.Struct({
  extra_data: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({ extra_pnginfo: Schema.optional(Schema.Struct({ workflow: Schema.optional(Schema.Unknown) })) }),
      [Schema.Record(Schema.String, Schema.Unknown)]
    )
  )
})

const saved = (path: string) => ComfySchema.TemplateSource.cases.Saved.make({ path: workflowPath(path) })
const fromGallery = (name: string, module?: string) =>
  ComfySchema.TemplateSource.cases.Gallery.make({
    name: galleryName(name),
    module: module === undefined ? undefined : galleryName(module)
  })

layer(Env, { buildPerTest: true })("Saved workflows and the template gallery", (it) => {
  it.effect("lists the user's workflows, leaving out the editor's bookmarks and other files", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const entries = yield* comfy("ListWorkflows")
      assert.deepStrictEqual(
        Array.map(entries, (entry) => [
          entry.path,
          entry.size,
          Option.map(Option.fromUndefinedOr(entry.modified), (modified) => DateTime.toEpochMillis(modified))
        ]),
        [
          [workflowPath("txt2img.json"), 100, Option.some(1_764_000_000_250)],
          [workflowPath("api/upscale.json"), 100, Option.some(1_764_000_000_250)]
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("reads a saved workflow, and names the path it cannot find", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const editor = yield* comfy("GetWorkflow", { path: workflowPath("txt2img.json") })
      assert.deepStrictEqual(editor.extra, { "effect-comfy": FakeComfy.savedSettings })
      const missing = yield* Effect.flip(comfy("GetWorkflow", { path: workflowPath("missing.json") }))
      assert.deepStrictEqual(missing, new ComfyError.WorkflowNotFound({ path: workflowPath("missing.json") }))
    }).pipe(Effect.scoped)
  )

  it.effect("lists ComfyUI's templates and the custom nodes' templates", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      assert.deepStrictEqual(yield* comfy("ListTemplates"), [
        {
          _tag: "Builtin",
          name: galleryName("default"),
          group: "Basics",
          title: "Image Generation",
          description: "Make a picture",
          mediaType: "image",
          tags: ["Text to Image", "Image"],
          models: ["SD1.5"],
          size: 4_265_146_304,
          usage: 120
        },
        { _tag: "Custom", name: galleryName("scale-photo"), module: galleryName("comfyui-scaler") }
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("finds a template by what it does, and a custom node's by its name", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const gallery = yield* comfy("ListTemplates")
      assert.deepStrictEqual(yield* comfy("SearchTemplates", { query: "txt2img" }), Array.take(gallery, 1))
      assert.deepStrictEqual(
        yield* comfy("SearchTemplates", { query: "scale my photo", localOnly: true }),
        Array.drop(gallery, 1)
      )
      assert.deepStrictEqual(yield* comfy("SearchTemplates", { query: "lip sync" }), [])
    }).pipe(Effect.scoped)
  )

  it.effect("describes a saved workflow in the editor format with the settings it carries", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const description = yield* comfy("DescribeTemplate", { source: saved("txt2img.json") })
      assert.deepStrictEqual(description.settings, FakeComfy.savedSettings)
      const prompt = Array.findFirst(description.parameters, (parameter) => parameter.address === "6.text")
      assert.deepStrictEqual(
        Option.map(prompt, (parameter) => parameter.names),
        Option.some(["Positive.text", "prompt"])
      )
    }).pipe(Effect.scoped)
  )

  it.effect("runs saved, gallery and inline workflows in the editor format, converted", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      yield* Stream.runDrain(comfy("RunTemplate", { source: saved("txt2img.json"), params: { prompt: "a dog" } }))
      const fromSaved = (yield* lastPrompt).prompt
      assert.strictEqual(fromSaved["6"]?.inputs["text"], "a dog")
      assert.strictEqual(fromSaved["3"]?.inputs["seed"], 156680208700286)

      yield* Stream.runDrain(comfy("RunTemplate", { source: fromGallery("scale-photo", "comfyui-scaler") }))
      assert.deepStrictEqual(Array.sort(Record.keys((yield* lastPrompt).prompt), Order.String), ["1", "2:4", "3"])

      yield* Stream.runDrain(
        comfy("RunTemplate", { source: inline(txt2imgEditor), params: { "Positive.text": "a fox" } })
      )
      assert.strictEqual((yield* lastPrompt).prompt["6"]?.inputs["text"], "a fox")

      const unknown = yield* Effect.flip(Stream.runDrain(comfy("RunTemplate", { source: fromGallery("nope") })))
      assert.include(expectError(ComfyError.ComfyRequestError, unknown).message, 'no workflow named "nope"')
    }).pipe(Effect.scoped)
  )

  // ComfyUI's save nodes write `extra_pnginfo` into what they make.
  it.effect("gives ComfyUI the workflow to save in the files, with the values that run", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const extra = Effect.flatMap(posted("/prompt"), (bodies) =>
        Effect.orDie(Schema.decodeUnknownEffect(ExtraData)(Array.last(bodies).pipe(Option.getOrUndefined)))
      )
      const embedded = Effect.flatMap(extra, ({ extra_data: data }) =>
        Effect.orDie(EditorWorkflow.decode(data?.extra_pnginfo?.workflow))
      )
      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(txt2imgEditor) }))
      assert.deepStrictEqual((yield* extra).extra_data?.extra_pnginfo?.workflow, txt2imgEditor)

      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: inline(txt2imgEditor),
          params: { "Positive.text": "a fox" },
          randomizeSeeds: true,
          extraData: { tag: "t-1" }
        })
      )
      const { prompt } = yield* lastPrompt
      const seeded = yield* embedded
      assert.deepStrictEqual(valuesIn(seeded, 6), Option.some(["a fox"]))
      assert.notStrictEqual(prompt["3"]?.inputs["seed"], 156680208700286)
      assert.strictEqual(
        Option.getOrUndefined(
          Option.map(valuesIn(seeded, 3), (values) => (Array.isArray(values) ? values[0] : values))
        ),
        prompt["3"]?.inputs["seed"]
      )
      assert.strictEqual((yield* extra).extra_data?.tag, "t-1")

      // The name that ComfyUI gives an uploaded file, not the one it had.
      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: inline(subgraphEditor),
          uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } },
          params: { "2:4.scale_by": 1.5 }
        })
      )
      const uploaded = yield* embedded
      assert.deepStrictEqual(
        [valuesIn(uploaded, 1), valuesIn(uploaded, 2)],
        [Option.some([(yield* lastPrompt).prompt["1"]?.inputs["image"], "image"]), Option.some([1.5])]
      )

      // What the caller gives counts, and nothing is as good as something.
      for (const own of [{}, { workflow: { nodes: [] } }]) {
        yield* Stream.runDrain(
          comfy("RunTemplate", { source: inline(txt2imgEditor), extraData: { extra_pnginfo: own } })
        )
        assert.deepStrictEqual((yield* extra).extra_data, { extra_pnginfo: own })
      }
      // ComfyUI saves the prompt itself, and that is all there is of this one.
      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(txt2img) }))
      assert.deepStrictEqual((yield* extra).extra_data ?? {}, {})
    }).pipe(Effect.scoped)
  )

  it.effect("runs a workflow that cannot hold the values, and saves none in the files", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      // One PrimitiveNode feeds both texts, and only one gets another value.
      const editor = yield* EditorWorkflow.decode(txt2imgEditor)
      const shared: EditorWorkflow.EditorWorkflow = {
        ...editor,
        nodes: [
          ...Array.map(editor.nodes, (node) =>
            node.type === "CLIPTextEncode"
              ? {
                  ...node,
                  inputs: [
                    ...(node.inputs ?? []),
                    { name: "text", type: "STRING", widget: { name: "text" }, link: 90 + Number(node.id) }
                  ]
                }
              : node
          ),
          { id: 90, type: "PrimitiveNode", widgets_values: ["a cat"], outputs: [{ name: "STRING", type: "STRING" }] }
        ],
        links: [...(editor.links ?? []), [96, 90, 0, 6, 1, "STRING"], [97, 90, 0, 7, 1, "STRING"]]
      }
      yield* Stream.runDrain(comfy("RunTemplate", { source: inline(shared), params: { "6.text": "a fox" } }))
      const { prompt } = yield* lastPrompt
      assert.deepStrictEqual([prompt["6"]?.inputs["text"], prompt["7"]?.inputs["text"]], ["a fox", "a cat"])
      const [body] = Array.takeRight(yield* posted("/prompt"), 1)
      const { extra_data: data } = yield* Effect.orDie(Schema.decodeUnknownEffect(ExtraData)(body))
      assert.isUndefined(data?.extra_pnginfo)
    }).pipe(Effect.scoped)
  )

  it.effect("saves a workflow, refusing to replace one unless asked", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { files } = yield* FakeComfy.Fake
      const original = yield* comfy("GetWorkflow", { path: workflowPath("txt2img.json") })
      const entry = yield* comfy("SaveWorkflow", { path: workflowPath("copies/fox.json"), workflow: original })
      assert.strictEqual(entry.path, "copies/fox.json")
      assert.deepStrictEqual(Record.get(yield* files, "workflows/copies/fox.json"), Option.some(original))

      const taken = yield* Effect.flip(
        comfy("SaveWorkflow", { path: workflowPath("copies/fox.json"), workflow: { nodes: [] } })
      )
      assert.deepStrictEqual(taken, new ComfyError.WorkflowExists({ path: workflowPath("copies/fox.json") }))
      yield* comfy("SaveWorkflow", { path: workflowPath("copies/fox.json"), workflow: { nodes: [] }, overwrite: true })
      assert.deepStrictEqual(yield* comfy("GetWorkflow", { path: workflowPath("copies/fox.json") }), { nodes: [] })
    }).pipe(Effect.scoped)
  )

  it.effect("moves and deletes saved workflows", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const moved = yield* comfy("MoveWorkflow", {
        from: workflowPath("txt2img.json"),
        to: workflowPath("archive/txt2img.json")
      })
      assert.strictEqual(moved.path, "archive/txt2img.json")
      const paths = Array.map(yield* comfy("ListWorkflows"), (entry) => entry.path)
      // ComfyUI lists the files by name, whatever folder they are in.
      assert.deepStrictEqual(paths, ["archive/txt2img.json", "api/upscale.json"])

      const taken = yield* Effect.flip(
        comfy("MoveWorkflow", { from: workflowPath("archive/txt2img.json"), to: workflowPath("api/upscale.json") })
      )
      assert.deepStrictEqual(taken, new ComfyError.WorkflowExists({ path: workflowPath("api/upscale.json") }))
      const gone = yield* Effect.flip(
        comfy("MoveWorkflow", { from: workflowPath("txt2img.json"), to: workflowPath("b.json") })
      )
      assert.deepStrictEqual(gone, new ComfyError.WorkflowNotFound({ path: workflowPath("txt2img.json") }))

      yield* comfy("DeleteWorkflow", { path: workflowPath("archive/txt2img.json") })
      const deleted = yield* Effect.flip(comfy("GetWorkflow", { path: workflowPath("archive/txt2img.json") }))
      assert.deepStrictEqual(deleted, new ComfyError.WorkflowNotFound({ path: workflowPath("archive/txt2img.json") }))
      const again = yield* Effect.flip(comfy("DeleteWorkflow", { path: workflowPath("archive/txt2img.json") }))
      assert.deepStrictEqual(again, new ComfyError.WorkflowNotFound({ path: workflowPath("archive/txt2img.json") }))
    }).pipe(Effect.scoped)
  )

  it("names only workflow files, keeping the editor's hidden files out of reach", () => {
    const isPath = Schema.is(ComfySchema.WorkflowPath)
    assert.isTrue(isPath("portraits/fox.json"))
    assert.isFalse(isPath("../secrets.json"))
    assert.isFalse(isPath(".index.json"))
    assert.isFalse(isPath(".hidden/fox.json"))
    assert.isFalse(isPath("notes.txt"))
  })

  it.effect("names the user on every request when one is set", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(ComfyClient.layer({ baseUrl, user: "alice" }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      yield* comfy("ListWorkflows")
      yield* comfy("GetWorkflow", { path: workflowPath("txt2img.json") })
      yield* (yield* client)("ListWorkflows")
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).users, ["alice", "alice", ""])
    }).pipe(Effect.scoped)
  )
})

layer(UnreachableComfyHost, { buildPerTest: true })("An unreachable ComfyUI", (it) => {
  const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

  it.effect("fails a direct call with ComfyUnreachable, whose message names no address", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        ComfyClient.layer({ baseUrl: new URL(`http://${refusedAddress}`) }).pipe(Layer.provide(refusingHttpClient))
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.deepStrictEqual(error, unreachable)
      assert.strictEqual(error.message, "ComfyUI could not be reached")
      assert.isUndefined(error.status)
    }).pipe(Effect.scoped)
  )

  it.effect("reaches a host's callers as ComfyUnreachable, without the address only the host knows", () =>
    Effect.gen(function* () {
      const url = yield* FakeComfy.hostUrl
      const context = yield* Layer.build(ComfyClient.layerRemote({ url, token: FakeComfy.token }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const error = yield* Effect.flip(comfy("ListModels", { folder: "checkpoints" }))
      // Equal to a fresh error, so nothing else crossed the wire.
      assert.deepStrictEqual(error, unreachable)
      assert.notInclude(Formatter.formatJson(error), refusedAddress)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })(
  "Custom headers, prompt options, images, masks, jobs, history v2, node search",
  (it) => {
    it.effect("sends custom ComfyConnection headers on both HTTP requests and WebSocket upgrades", () =>
      Effect.gen(function* () {
        const { baseUrl } = yield* ComfyConnection.ComfyConnection
        const http = yield* HttpClient.HttpClient
        const wsCtor = yield* Socket.WebSocketConstructor
        const seenHttp = yield* Ref.make<ReadonlyArray<Headers.Headers>>([])
        const seenWs: Array<Headers.Headers> = []
        const decodeHeaderRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.String))

        const spyHttp = HttpClient.make((request) =>
          Effect.flatMap(
            Ref.update(seenHttp, (all) => [...all, request.headers]),
            () => http.execute(request)
          )
        )
        const spyWs: typeof Socket.WebSocketConstructor.Service = (url, protocols) => {
          if (Predicate.isObject(protocols) && Predicate.hasProperty(protocols, "headers")) {
            const decoded = decodeHeaderRecord(protocols.headers)
            if (Option.isSome(decoded)) {
              seenWs.push(Headers.fromInput(decoded.value))
            }
          }
          return wsCtor(url, protocols)
        }

        const ctx = yield* Layer.build(
          ComfyClient.layer({
            baseUrl,
            user: "alice",
            headers: { "x-api-key": "k-secret", "cf-access-client-id": "cid-1" }
          }).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HttpClient.HttpClient, spyHttp),
                Layer.succeed(Socket.WebSocketConstructor, (url, protocols) => spyWs(url, protocols))
              )
            )
          )
        )
        const comfy = Context.get(ctx, ComfyClient.ComfyClient)
        yield* comfy("GetSystemStats")
        // Open the WebSocket via Events and wait for the initial connection event.
        const events = yield* Stream.runCollect(Stream.take(comfy("Events", {}), 1))
        assert.strictEqual(events.length, 1)

        const httpHeaders = yield* Ref.get(seenHttp)
        assert.isTrue(Array.isReadonlyArrayNonEmpty(httpHeaders))
        for (const h of httpHeaders) {
          assert.deepStrictEqual(Headers.get(h, "x-api-key"), Option.some("k-secret"))
          assert.deepStrictEqual(Headers.get(h, "cf-access-client-id"), Option.some("cid-1"))
          assert.deepStrictEqual(Headers.get(h, "comfy-user"), Option.some("alice"))
        }

        assert.isTrue(Array.isReadonlyArrayNonEmpty(seenWs))
        for (const h of seenWs) {
          assert.deepStrictEqual(Headers.get(h, "x-api-key"), Option.some("k-secret"))
          assert.deepStrictEqual(Headers.get(h, "cf-access-client-id"), Option.some("cid-1"))
        }
      }).pipe(Effect.scoped)
    )

    it.effect("forwards outputs, queueNumber, extraData and workflowMetadata on QueuePrompt, Run and RunTemplate", () =>
      Effect.gen(function* () {
        const comfy = yield* client
        const PromptBody = Schema.Struct({
          number: Schema.optional(Schema.Finite),
          partial_execution_targets: Schema.optional(Schema.Array(Schema.String)),
          extra_data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
          workflow_metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
        })
        const decodePromptBody = Schema.decodeUnknownEffect(PromptBody)

        yield* ComfySchema.outputsOf(
          comfy("Run", {
            workflow: workflow("KSampler"),
            outputs: ["9"],
            queueNumber: -1,
            extraData: { run_tag: "r-1" }
          })
        )
        yield* ComfySchema.outputsOf(
          comfy("RunTemplate", {
            source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: txt2img }),
            queueNumber: 42,
            extraData: { tpl_tag: "tpl-1" },
            workflowMetadata: { name: "txt2img" }
          })
        )
        yield* comfy("QueuePrompt", {
          workflow: workflow("Waits"),
          outputs: ["9"],
          queueNumber: 7,
          extraData: { trace_id: "t-1", extra_pnginfo: { workflow: { title: "demo" } } },
          workflowMetadata: { tag: "v1", title: "demo" }
        })

        const bodies = yield* Effect.forEach(yield* posted("/prompt"), (body) => Effect.orDie(decodePromptBody(body)))
        assert.strictEqual(bodies.length, 3)
        assert.strictEqual(bodies[0]?.number, -1)
        assert.deepStrictEqual(bodies[0]?.partial_execution_targets, ["9"])
        assert.deepStrictEqual(bodies[0]?.extra_data, { run_tag: "r-1" })
        assert.strictEqual(bodies[1]?.number, 42)
        assert.deepStrictEqual(bodies[1]?.extra_data, { tpl_tag: "tpl-1" })
        assert.deepStrictEqual(bodies[1]?.workflow_metadata, { name: "txt2img" })
        assert.strictEqual(bodies[2]?.number, 7)
        assert.deepStrictEqual(bodies[2]?.partial_execution_targets, ["9"])
        assert.deepStrictEqual(bodies[2]?.extra_data, {
          trace_id: "t-1",
          extra_pnginfo: { workflow: { title: "demo" } }
        })
        assert.deepStrictEqual(bodies[2]?.workflow_metadata, { tag: "v1", title: "demo" })
      }).pipe(Effect.scoped)
    )

    it.effect("fetches one channel via GetImage and uploads masks via UploadMask", () =>
      Effect.gen(function* () {
        const comfy = yield* client
        const full = yield* comfy("GetImage", FakeComfy.outputImage)
        assert.isTrue(Bytes.Equivalence(full, FakeComfy.imageBytes))

        const colors = yield* comfy("GetImage", { ...FakeComfy.outputImage, channel: "rgb" })
        assert.deepStrictEqual(
          yield* samplesOf(colors),
          Option.some(["RGB", [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]])
        )
        const alpha = yield* comfy("GetImage", { ...FakeComfy.outputImage, channel: "a" })
        assert.deepStrictEqual(
          yield* samplesOf(alpha),
          Option.some(["RGBA", [0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 255]])
        )

        // ComfyUI keeps the original's colors and takes the mask's alpha:
        // an RGB mask has none, so the result is opaque.
        const original = yield* comfy("UploadImage", {
          image: FakeComfy.imageBytes,
          filename: "subject.png",
          subfolder: "edits"
        })
        const opaqueMask = yield* Png.encode({
          width: 2,
          height: 2,
          mode: "RGB",
          samples: new Uint8Array(12),
          text: []
        })
        const mask = yield* comfy("UploadMask", {
          image: opaqueMask,
          filename: "subject-mask.png",
          originalRef: original,
          subfolder: "edits",
          type: "input",
          overwrite: true
        })
        assert.deepStrictEqual(mask, { filename: "subject-mask.png", subfolder: "edits", type: "input" })
        assert.deepStrictEqual(
          yield* samplesOf(yield* comfy("GetImage", mask)),
          Option.some(["RGBA", [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]])
        )

        // An original ComfyUI does not have: it still answers with the
        // mask's reference, but writes nothing there.
        const orphan = yield* comfy("UploadMask", {
          image: opaqueMask,
          filename: "orphan-mask.png",
          originalRef: { filename: "does-not-exist.png", subfolder: "", type: "input" }
        })
        assert.deepStrictEqual(orphan, { filename: "orphan-mask.png", subfolder: "", type: "input" })
        const missing = yield* Effect.flip(comfy("GetImage", orphan))
        assert.strictEqual(expectError(ComfyError.ComfyRequestError, missing).status, 404)
      }).pipe(Effect.scoped)
    )

    it.effect("queries ListJobs, GetJob, SearchNodes and SuggestNodes", () =>
      Effect.gen(function* () {
        const comfy = yield* client
        const okId = yield* ComfySchema.randomPromptId
        const failId = yield* ComfySchema.randomPromptId
        const waitId = yield* ComfySchema.randomPromptId

        yield* ComfySchema.outputsOf(
          comfy("Run", {
            workflow: workflow("KSampler"),
            promptId: okId,
            outputs: ["9"],
            extraData: { extra_pnginfo: { workflow: { id: "editor-1" } } }
          })
        )
        yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: workflow("Fails"), promptId: failId })))
        yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId: waitId })

        // Every job, newest first, with no limit unless one is asked for.
        const allJobs = yield* comfy("ListJobs", {})
        assert.deepStrictEqual(
          Array.map(allJobs.jobs, (job) => [job.id, job.status]),
          [
            [waitId, "pending"],
            [failId, "failed"],
            [okId, "completed"]
          ]
        )
        assert.deepStrictEqual(allJobs.pagination, { offset: 0, total: 3, hasMore: false })
        const okEntry = allJobs.jobs[2]
        assert.strictEqual(okEntry?.workflowId, "editor-1")
        assert.strictEqual(okEntry?.outputsCount, 1)
        assert.strictEqual(okEntry?.previewableOutputsCount, 1)
        assert.deepStrictEqual(okEntry?.previewOutput, { ...FakeComfy.outputImage, nodeId: "9", mediaType: "images" })
        assert.strictEqual(allJobs.jobs[0]?.outputsCount, 0)

        const failedOnly = yield* comfy("ListJobs", { status: ["failed", "cancelled"] })
        assert.deepStrictEqual(
          Array.map(failedOnly.jobs, (job) => job.id),
          [failId]
        )
        assert.strictEqual(failedOnly.jobs[0]?.executionError?.classType, "KSampler")

        const ofWorkflow = yield* comfy("ListJobs", { workflowId: "editor-1" })
        assert.deepStrictEqual(
          Array.map(ofWorkflow.jobs, (job) => job.id),
          [okId]
        )

        const oldestFirst = yield* comfy("ListJobs", { sortBy: "created_at", sortOrder: "asc" })
        assert.deepStrictEqual(
          Array.map(oldestFirst.jobs, (job) => job.id),
          [okId, failId, waitId]
        )

        // Offset paging.
        const page1 = yield* comfy("ListJobs", { limit: 2 })
        assert.strictEqual(page1.jobs.length, 2)
        assert.deepStrictEqual(page1.pagination, { offset: 0, limit: 2, total: 3, hasMore: true })
        const page2 = yield* comfy("ListJobs", { offset: 2, limit: 2 })
        assert.deepStrictEqual(
          Array.map(page2.jobs, (job) => job.id),
          [okId]
        )
        assert.deepStrictEqual(page2.pagination, { offset: 2, limit: 2, total: 3, hasMore: false })

        // GetJob: completed, failed, queued, and PromptNotFound
        const okJob = yield* comfy("GetJob", { promptId: okId })
        assert.strictEqual(okJob.status, "completed")
        assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(okJob.outputs ?? {})))
        assert.deepStrictEqual(okJob.workflow?.["prompt"], workflow("KSampler"))
        assert.strictEqual(okJob.executionStatus?.["status_str"], "success")

        const failJob = yield* comfy("GetJob", { promptId: failId })
        assert.strictEqual(failJob.status, "failed")
        assert.strictEqual(failJob.executionError?.message, "CUDA out of memory")

        const waitJob = yield* comfy("GetJob", { promptId: waitId })
        assert.strictEqual(waitJob.status, "pending")
        assert.isUndefined(waitJob.outputs)

        const missingJob = yield* Effect.flip(comfy("GetJob", { promptId: promptIdOf("missing-job") }))
        assert.deepStrictEqual(missingJob, new ComfyError.PromptNotFound({ promptId: promptIdOf("missing-job") }))

        // SearchNodes: query, category, outputOnly, limit
        const samplers = yield* comfy("SearchNodes", { query: "sampler" })
        assert.isTrue(samplers.total >= 1)
        assert.isTrue(Array.some(samplers.nodes, (node) => node.name === "KSampler"))

        const outputs = yield* comfy("SearchNodes", { outputOnly: true })
        assert.isTrue(Array.every(outputs.nodes, (node) => node.outputNode))
        assert.isTrue(Array.some(outputs.nodes, (node) => node.name === "SaveImage"))

        const limited = yield* comfy("SearchNodes", { limit: 2 })
        assert.strictEqual(limited.nodes.length, 2)
        assert.isTrue(limited.total >= 2)

        // SuggestNodes: from the server's classes, or why not
        const { inputs, outputs: given } = yield* comfy("SuggestNodes", { nodeClass: "KSampler", output: "LATENT" })
        assert.deepStrictEqual(inputs, [])
        assert.strictEqual(given[0]?.to[0]?.classType, "VAEDecode")
        assert.strictEqual(given[0]?.to[0]?.input, "samples")
        assert.deepStrictEqual(
          yield* Effect.flip(comfy("SuggestNodes", { nodeClass: "KSampler", input: "latent" })),
          new ComfyError.NodeSlotNotFound({
            nodeClass: "KSampler",
            missing: "input",
            slot: "latent",
            choices: [
              "model",
              "seed",
              "steps",
              "cfg",
              "sampler_name",
              "scheduler",
              "positive",
              "negative",
              "latent_image",
              "denoise"
            ]
          })
        )
      }).pipe(Effect.scoped)
    )
  }
)

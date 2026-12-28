/**
 * What a client of a host makes of its connection: why it is refused, when
 * nothing answers, and what goes on when one call fails. The host's side is in
 * `HostLogin.test.ts` and `ComfyHost.test.ts`.
 */
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Layer,
  MutableRef,
  Queue,
  Record,
  Redacted,
  Ref,
  Result,
  Schema,
  type Scope,
  Stream,
  String
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfyEvents, ComfyRpcs } from "../src/index.ts"
import { socketProtocolLayer } from "../src/internal/remoteClient.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { openHost } from "./hosts.ts"
import { breakableSockets, dies, only, refusedSocket, through } from "./network.ts"
import { inBackground, names, workflow } from "./runs.ts"

type Comfy = ComfyClient.ComfyClient["Service"]

const { token } = FakeComfy

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
const refused = (status: number, message: string) =>
  new ComfyError.ComfyRequestError({ reason: new ComfyError.ErrorStatus({ status, message }) })
const tokenRefused = refused(401, "The ComfyUI host refused the token")

const protocols = ["websocket", "http"] as const

/** How a call, a stream and a stream as a queue fail. */
const failures = (comfy: Comfy) =>
  Effect.all([
    Effect.flip(comfy("GetSystemStats")),
    Effect.flip(Stream.runDrain(comfy("QueueStatus"))),
    Effect.flip(Effect.flatMap(comfy("QueueStatus", undefined, { asQueue: true }), (queue) => Queue.collect(queue)))
  ])

const wrong = "wrong-token-7f3a91"

/** What a client sends that the host refuses, and how it says so. */
const refusals = {
  "no token": [{}, tokenRefused],
  "another token": [{ token: Redacted.make(wrong) }, tokenRefused],
  "a page's origin that the host does not list": [
    { token, headers: { origin: "https://elsewhere.example" } },
    refused(403, "The ComfyUI host refused the request's Origin, or a proxy in front of it refused the request")
  ]
} as const

/** Lets `n` seconds pass one by one, for what waits a second again and again. */
const seconds = (n: number) => Effect.repeat(TestClock.adjust("1 second"), { times: n - 1 })

/** A client whose WebSocket is refused each time, and whose requests go to `http`. */
const socketless = (
  url: string,
  http: HttpClient.HttpClient,
  onTry: (...opened: Parameters<Socket.WebSocketConstructor["Service"]>) => void = () => undefined
) =>
  Effect.map(
    Layer.build(
      ComfyClient.layerRemote({ url }).pipe(
        Layer.provide([
          Layer.succeed(Socket.WebSocketConstructor, (...opened) => {
            onTry(...opened)
            return refusedSocket
          }),
          Layer.succeed(HttpClient.HttpClient, http),
          Layer.succeed(FetchHttpClient.RequestInit, { credentials: "include" })
        ])
      )
    ),
    (context) => Context.get(context, ComfyClient.ComfyClient)
  )

layer(FakeComfyNode, { buildPerTest: true })("A client of a host", (test) => {
  test.effect.each(Array.cartesian(Record.keys(refusals), protocols))(
    "is told that it is refused for %s, over %s",
    ([sends, protocol]) =>
      Effect.gen(function* () {
        const [sent, error] = refusals[sends]
        const comfy = yield* (yield* openHost({ protocol })).client(sent)
        const told = yield* failures(comfy)
        assert.deepStrictEqual(told, [error, error, error])
        const said = Array.flatMap(told, (each) => [
          each.message,
          Formatter.format(each),
          Cause.pretty(Cause.fail(each))
        ])
        assert.notInclude(Array.join(said, "\n"), wrong)
      }).pipe(Effect.scoped)
  )

  test.effect.each([
    ["a WebSocket", Layer.build(ComfyClient.layerRemote({ url: "ws://127.0.0.1:1/rpc" }))],
    ["HTTP", Layer.build(ComfyClient.layerRemoteHttp({ url: "http://127.0.0.1:1/rpc" }))]
  ] as const)("is told that nothing answers, over %s", ([, built]) =>
    Effect.gen(function* () {
      const comfy = Context.get(yield* built, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* failures(comfy), [unreachable, unreachable, unreachable])
    }).pipe(Effect.scoped)
  )

  // A WebSocket never says why it did not open, so that takes a request.
  test.effect("takes a refusal for a host that is down when it has no HttpClient", () =>
    Effect.gen(function* () {
      const { rpc } = yield* openHost()
      const url = String.replace(rpc.href, /^http/, "ws")
      const context = yield* Effect.updateContext(
        Layer.build(ComfyClient.layerRemote({ url })),
        (all: Context.Context<HttpClient.HttpClient | Scope.Scope | Socket.WebSocketConstructor>) =>
          Context.omit(HttpClient.HttpClient)(all)
      )
      assert.deepStrictEqual(yield* failures(Context.get(context, ComfyClient.ComfyClient)), [
        unreachable,
        unreachable,
        unreachable
      ])
    }).pipe(Effect.scoped)
  )

  test.effect("asks why its socket did not open at most once every five seconds", () =>
    Effect.gen(function* () {
      const tries = MutableRef.make(0)
      const asked = MutableRef.make(0)
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          MutableRef.increment(asked)
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))
        })
      )
      const comfy = yield* socketless("ws://host.invalid/rpc", http, () => {
        MutableRef.increment(tries)
      })
      yield* seconds(4)
      assert.isAbove(MutableRef.get(tries), 3)
      assert.strictEqual(MutableRef.get(asked), 1)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), tokenRefused)
      yield* seconds(4)
      assert.strictEqual(MutableRef.get(asked), 2)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), tokenRefused)
    }).pipe(Effect.scoped)
  )

  test.effect("waits two seconds for the reason, and no longer", () =>
    Effect.gen(function* () {
      const comfy = yield* socketless(
        "ws://host.invalid/rpc",
        HttpClient.make(() => Effect.never)
      )
      const call = yield* Effect.forkChild(Effect.flip(comfy("GetSystemStats")))
      yield* TestClock.adjust("1999 millis")
      assert.isUndefined(call.pollUnsafe())
      yield* TestClock.adjust("1 millis")
      assert.deepStrictEqual(yield* Fiber.join(call), unreachable)
    }).pipe(Effect.scoped)
  )

  test.effect("asks at the socket's own address, and takes no other's refusal for the host's", () =>
    Effect.gen(function* () {
      const asked = MutableRef.make<ReadonlyArray<readonly [url: string, init: unknown]>>([])
      // The app's client follows redirects by itself, to a path that answers 401.
      const redirecting = HttpClient.make((request, url, _signal, fiber) =>
        Effect.sync(() => {
          const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
          MutableRef.update(asked, (all) => Array.append(all, [url.href, init] as const))
          return HttpClientResponse.fromWeb(
            request,
            url.pathname === "/rpc"
              ? new Response(null, { status: 302, headers: { location: "/elsewhere" } })
              : new Response(null, { status: 401 })
          )
        })
      )
      // A scheme may be in upper case.
      const comfy = yield* socketless("WS://host.invalid/rpc", HttpClient.followRedirects(redirecting))
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      // `fetch` is told not to follow one, and keeps the app's own options.
      const init = { credentials: "include", redirect: "manual" }
      assert.deepStrictEqual(Array.take(MutableRef.get(asked), 2), [
        ["http://host.invalid/rpc", init],
        ["http://host.invalid/elsewhere", init]
      ])
    }).pipe(Effect.scoped)
  )

  // A page's WebSocket is given no header, as it fails when it is, and sends the login itself.
  test.effect(
    "opens its socket at an address with a login as it is given, and asks why it did not open with a header",
    () =>
      Effect.gen(function* () {
        const opened = MutableRef.make<ReadonlyArray<unknown>>([])
        const asked = MutableRef.make<ReadonlyArray<unknown>>([])
        const http = HttpClient.make((request, url) =>
          Effect.sync(() => {
            MutableRef.update(asked, (all) => Array.append(all, [url.href, request.headers["authorization"]]))
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))
          })
        )
        const comfy = yield* socketless("ws://me:secret@host.invalid/rpc", http, (...socket) => {
          MutableRef.update(opened, (all) => Array.append(all, socket))
        })
        yield* TestClock.adjust("1 second")
        assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), tokenRefused)
        assert.deepStrictEqual(MutableRef.get(opened)[0], ["ws://me:secret@host.invalid/rpc", undefined])
        assert.deepStrictEqual(MutableRef.get(asked), [["http://host.invalid/rpc", "Basic bWU6c2VjcmV0"]])
      }).pipe(Effect.scoped)
  )

  test.effect("is given a stream as a queue when it asks for one", () =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openHost()).client()
      const events = yield* comfy("Run", { workflow: workflow("KSampler") }, { asQueue: true })
      assert.strictEqual(names(yield* Queue.collect(events)).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  test.effect("runs the program's connection hooks as its socket opens and closes", () =>
    Effect.gen(function* () {
      const heard = yield* Queue.unbounded<string>()
      const sockets = yield* breakableSockets
      const comfy = yield* (yield* openHost()).client().pipe(
        Effect.provideService(Socket.WebSocketConstructor, sockets.constructor),
        Effect.provideService(RpcClient.ConnectionHooks, {
          onConnect: Queue.offer(heard, "connected"),
          onDisconnect: Queue.offer(heard, "disconnected")
        })
      )
      yield* comfy("GetSystemStats")
      assert.strictEqual(yield* Queue.take(heard), "connected")
      yield* sockets.cut
      assert.strictEqual(yield* Queue.take(heard), "disconnected")
    }).pipe(Effect.scoped)
  )
})

const known = ComfyEvents.ServerEvent.cases

/** Two procedures as version 0.0.4 has them, whose `Events` knows only these. */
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

/** Clients of a ComfyUI whose list of embeddings meets a bug in the program that asks it. */
const buggy = {
  "in this process": Effect.map(through(only("/api/embeddings", dies("a bug"))), ({ comfy }) => comfy),
  "of a host": Effect.gen(function* () {
    const { connection } = yield* through(only("/api/embeddings", dies("a bug")))
    return yield* (yield* openHost({}, { connection })).client()
  })
}

layer(FakeComfyNode, { buildPerTest: true })("A call that dies", (test) => {
  test.effect.each([
    ["in this process", "a bug"],
    ["of a host", "Internal error"]
  ] as const)("ends no other of its client's, for a client %s", ([place, defect]) =>
    Effect.gen(function* () {
      const comfy = yield* buggy[place]
      const queues = yield* inBackground(comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      const exit = yield* Effect.exit(comfy("ListEmbeddings"))
      assert.deepStrictEqual(Exit.findDefect(exit), Result.succeed(defect))
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )

  test.effect("is an older client's Events at the first event it does not know, and no other of its calls", () =>
    Effect.gen(function* () {
      const { rpc } = yield* openHost()
      const url = String.replace(rpc.href, /^http/, "ws")
      const protocol = yield* Layer.build(socketProtocolLayer({ url, token }))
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
})

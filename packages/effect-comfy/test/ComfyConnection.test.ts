/**
 * Where a connection finds ComfyUI, and how its WebSocket opens, drops, comes
 * back and closes. Whether a silent socket still works is in
 * `socketProbes.test.ts`.
 */
import { assert, describe, it, layer } from "@effect/vitest"
import {
  Array,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Latch,
  Option,
  Predicate,
  PubSub,
  Queue,
  Result,
  Schedule,
  Scope,
  Stream
} from "effect"
import { Headers } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError, ComfyEvents } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import * as Network from "./network.ts"
import * as ScriptedComfy from "./scriptedComfy.ts"
import { keepingLog, recording } from "./telemetry.ts"

const { Idle, Connecting, Connected, Reconnecting, GaveUp } = ComfyConnection.ConnectionState.cases
const idle = Idle.make({})
const connecting = Connecting.make({})
const connected = Connected.make({})
const reconnecting = Reconnecting.make({})
const gaveUp = GaveUp.make({})

const unreachable = Exit.fail(new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) }))

// Where a connection to `baseUrl` says ComfyUI is, and what a request and a
// WebSocket ask for there.
const reachedFrom = (baseUrl: string, options?: Partial<ComfyConnection.Options>) =>
  Effect.gen(function* () {
    const comfy = yield* ScriptedComfy.make({ ...options, baseUrl: new URL(baseUrl), clientId: "me" })
    yield* comfy.connection.http.get("/api/prompt")
    yield* comfy.greeted
    return { baseUrl: comfy.connection.baseUrl.href, reached: yield* comfy.reached }
  }).pipe(Effect.scoped)

describe("The address of a ComfyUI", () => {
  it.effect.each([
    ["http://127.0.0.1:8188", "http://127.0.0.1:8188/", "http://127.0.0.1:8188", "ws://127.0.0.1:8188"],
    // Under a proxy's path; the query and the fragment are no part of it.
    [
      "https://comfy.test/proxy/comfy/?token=a#top",
      "https://comfy.test/proxy/comfy/",
      "https://comfy.test/proxy/comfy",
      "wss://comfy.test/proxy/comfy"
    ],
    // A WebSocket's address names the same server, over HTTP.
    ["ws://127.0.0.1:8188", "http://127.0.0.1:8188/", "http://127.0.0.1:8188", "ws://127.0.0.1:8188"],
    [
      "wss://comfy.test/proxy/?token=a#top",
      "https://comfy.test/proxy/",
      "https://comfy.test/proxy",
      "wss://comfy.test/proxy"
    ],
    // A path that starts with two slashes, as a host does after a scheme.
    [
      "http://comfy.test//other.test/",
      "http://comfy.test//other.test/",
      "http://comfy.test//other.test",
      "ws://comfy.test//other.test"
    ],
    ["http://me:secret@comfy.test", "http://comfy.test/", "http://comfy.test", "ws://comfy.test"]
  ] as const)("%s", ([given, baseUrl, http, webSocket]) =>
    Effect.gen(function* () {
      const found = yield* reachedFrom(given)
      assert.strictEqual(found.baseUrl, baseUrl)
      assert.deepStrictEqual(
        Array.map(found.reached, ({ url }) => url),
        [`${http}/api/prompt`, `${webSocket}/ws?clientId=me`]
      )
    })
  )

  it.effect.each([
    ["no login", "http://comfy.test", undefined, undefined],
    ["a user name and a password", "http://me:secret@comfy.test", undefined, "Basic bWU6c2VjcmV0"],
    ["a user name alone", "http://me@comfy.test", undefined, "Basic bWU6"],
    ["a password alone", "http://:secret@comfy.test", undefined, "Basic OnNlY3JldA=="],
    // `mé:p@ss%`, encoded as the URL asks, but for the last `%`, which encodes nothing.
    ["letters a URL encodes", "http://m%C3%A9:p%40ss@comfy.test", undefined, "Basic bcOpOnBAc3M="],
    ["a % that encodes nothing", "http://me:50%@comfy.test", undefined, "Basic bWU6NTAl"],
    ["a header of its own", "http://me:secret@comfy.test", { Authorization: "Bearer key" }, "Bearer key"]
  ] as const)("sends the login of a URL with %s, to the WebSocket too", ([, baseUrl, headers, authorization]) =>
    Effect.gen(function* () {
      const { reached } = yield* reachedFrom(baseUrl, { headers })
      assert.deepStrictEqual(
        Array.map(reached, (each) => Option.getOrUndefined(Headers.get(each.headers, "authorization"))),
        [authorization, authorization]
      )
    })
  )

  it.effect("sends its headers with each request and each WebSocket, and the user with each request", () =>
    Effect.gen(function* () {
      const { reached } = yield* reachedFrom("http://comfy.test", { headers: { "x-api-key": "k" }, user: "alice" })
      assert.deepStrictEqual(
        Array.map(reached, ({ headers }) => [headers["x-api-key"], headers["comfy-user"]]),
        [
          ["k", "alice"],
          ["k", undefined]
        ]
      )
    })
  )
})

const defectOf = (options: Partial<ComfyConnection.Options>) =>
  Effect.map(Effect.exit(Effect.scoped(ScriptedComfy.make(options))), (exit) =>
    Result.getOrUndefined(Exit.findDefect(exit))
  )

describe("An option that a connection cannot take", () => {
  const longerThanZero = "a finite duration longer than zero"
  const refused = {
    baseUrl: {
      value: "a URL of another scheme, or one without its http://",
      expected: "an http:, https:, ws: or wss: URL"
    }
  }

  it.effect.each([
    // The same words for each address, so none repeats a user name, a password
    // or a token. `admin:` and `localhost:` are read as the scheme.
    ...Array.map(
      [
        "ftp://comfy.test/",
        "tcp://admin:hunter2@comfy.test:8188/?token=abc#top",
        "admin:hunter2@comfy.test:8188",
        "localhost:8188"
      ],
      (address) => [{ baseUrl: new URL(address) }, "baseUrl", refused.baseUrl.value, refused.baseUrl.expected] as const
    ),
    ...Array.flatMap(["connectTimeout", "checkAfter", "unreachableAfter", "closeAfter"] as const, (option) =>
      Array.map(
        [0, "-1 second", Duration.infinity] as const,
        (value) => [{ [option]: value }, option, Formatter.format(value), longerThanZero] as const
      )
    ),
    ...Array.map(
      [0, "-1 second", Duration.infinity] as const,
      (probeAfter) =>
        [{ probeAfter }, "probeAfter", Formatter.format(probeAfter), `${longerThanZero}, or false`] as const
    ),
    [{ checkAfter: "1 minute" }, "checkAfter", '"1 minute"', "shorter than unreachableAfter (30s)"] as const
  ])("%o", ([options, option, value, expected]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* defectOf(options), new ComfyConnection.InvalidOption({ option, value, expected }))
    })
  )

  it.effect("is none of these", () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* defectOf({ checkAfter: "1 second", unreachableAfter: "2 seconds" }))
      assert.isUndefined(yield* defectOf({ probeAfter: "1 second", closeAfter: "1 second" }))
      assert.isUndefined(yield* defectOf({ probeAfter: false }))
    })
  )
})

describe("A WebSocket that does not open", () => {
  const everySecond = Schedule.spaced("1 second")

  it.effect("is tried again on the schedule, while events waits as long as the connect timeout", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ connectTimeout: "3 seconds", reconnect: everySecond })
      yield* comfy.setSockets("refuses")
      const listening = yield* comfy.listen
      yield* TestClock.adjust("2500 millis")
      assert.strictEqual((yield* comfy.counts).sockets, 3)
      assert.isUndefined(listening.pollUnsafe())
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Fiber.join(listening), unreachable)
    }).pipe(Effect.scoped)
  )

  // One try has `connectTimeout` in all to open and to hear ComfyUI's first message.
  it.effect.each([
    ["hangs", "its handshake is never answered"],
    ["mute", "it opens, and says nothing"]
  ] as const)("has the connect timeout when it %s: %s", ([sockets]) =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ connectTimeout: "20 seconds", reconnect: everySecond })
      yield* comfy.setSockets(sockets)
      yield* comfy.listen
      yield* TestClock.adjust("19 seconds")
      assert.strictEqual((yield* comfy.counts).sockets, 1)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual((yield* comfy.counts).sockets, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("has one connect timeout for opening and for the first message together", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ connectTimeout: "3 seconds", reconnect: everySecond })
      yield* comfy.setSockets("hangs")
      yield* comfy.listen
      yield* TestClock.adjust("2 seconds")
      yield* comfy.openSockets
      yield* TestClock.adjust("500 millis")
      assert.strictEqual((yield* comfy.counts).sockets, 1)
      yield* TestClock.adjust("1500 millis")
      assert.strictEqual((yield* comfy.counts).sockets, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("fails events as soon as the schedule ends, and is tried anew by the next events", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ connectTimeout: "1 minute", reconnect: Schedule.recurs(2) })
      const states = yield* comfy.states
      yield* comfy.setSockets("refuses")
      for (const sockets of [3, 6]) {
        assert.deepStrictEqual(yield* Effect.exit(Effect.scoped(comfy.connection.events)), unreachable)
        assert.strictEqual((yield* comfy.counts).sockets, sockets)
        assert.deepStrictEqual(yield* Queue.takeN(states, 2), [connecting, gaveUp])
      }
      yield* comfy.setSockets("greets")
      yield* comfy.greeted
      assert.deepStrictEqual(yield* Queue.takeN(states, 2), [connecting, connected])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves no subscription in the scope of the caller that events failed", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ reconnect: Schedule.recurs(0) })
      yield* comfy.setSockets("refuses")
      const caller = yield* Scope.make()
      assert.deepStrictEqual(yield* Effect.exit(Scope.provide(comfy.connection.events, caller)), unreachable)
      assert.isTrue(Predicate.isTagged(caller.state, "Empty"))
    }).pipe(Effect.scoped)
  )
})

describe("A WebSocket that closes", () => {
  it.effect("is opened again at once when it was up for a second", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ reconnect: Schedule.spaced("1 minute") })
      const events = yield* comfy.greeted
      for (const connects of [2, 3]) {
        yield* TestClock.adjust("1 second")
        yield* comfy.dropSockets
        assert.deepStrictEqual(yield* PubSub.takeBetween(events, 2, 2), [
          ComfyEvents.ServerEvent.cases.Connected.make({}),
          ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 0 })
        ])
        assert.strictEqual(yield* comfy.connection.connects, connects)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("is tried again on the schedule when it closed sooner", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ reconnect: Schedule.spaced("1 second") })
      const states = yield* comfy.states
      yield* comfy.setSockets("drops")
      // The socket has closed again by the time `events` looks, so it waits.
      yield* comfy.listen
      assert.deepStrictEqual(yield* Queue.takeN(states, 3), [connecting, connected, reconnecting])
      yield* TestClock.adjust("500 millis")
      assert.strictEqual((yield* comfy.counts).sockets, 1)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual((yield* comfy.counts).sockets, 3)
    }).pipe(Effect.scoped)
  )
})

describe("Connection hooks", () => {
  it.effect("run as the socket connects and closes, for good at the end too, but not for a try that failed", () =>
    Effect.gen(function* () {
      const calls = yield* Queue.unbounded<string>()
      const scope = yield* Scope.make()
      const comfy = yield* Scope.provide(
        ScriptedComfy.make(
          { reconnect: Schedule.spaced("1 second") },
          { onConnect: Queue.offer(calls, "connect"), onDisconnect: Queue.offer(calls, "disconnect") }
        ),
        scope
      )
      const states = yield* comfy.states
      yield* comfy.greeted
      yield* TestClock.adjust("1 second")
      yield* comfy.setSockets("refuses")
      yield* comfy.dropSockets
      yield* TestClock.adjust("2 seconds")
      yield* comfy.setSockets("greets")
      yield* TestClock.adjust("1 second")
      yield* Scope.close(scope, Exit.void)
      assert.deepStrictEqual(yield* Queue.takeAll(calls), ["connect", "disconnect", "connect", "disconnect"])
      assert.deepStrictEqual(yield* Queue.takeAll(states), [connecting, connected, reconnecting, connected, idle])
    }).pipe(Effect.scoped)
  )

  it.effect("leave the socket up when one fails", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({}, { onConnect: Effect.die("a bug") })
      yield* comfy.greeted
      assert.strictEqual(yield* comfy.connection.connects, 1)
    }).pipe(Effect.scoped)
  )

  it.effect("run once nobody is given the socket that closed", () =>
    Effect.gen(function* () {
      const made = yield* Deferred.make<ComfyConnection.ComfyConnection["Service"]>()
      const given = yield* Deferred.make<boolean>()
      const comfy = yield* ScriptedComfy.make(
        { reconnect: Schedule.spaced("1 second") },
        {
          onDisconnect: Effect.flatMap(Deferred.await(made), (connection) =>
            Effect.scoped(connection.events).pipe(
              Effect.timeoutOption("1 second"),
              Effect.exit,
              Effect.flatMap((exit) => Deferred.succeed(given, Exit.isSuccess(exit) && Option.isSome(exit.value)))
            )
          )
        }
      )
      yield* Deferred.succeed(made, comfy.connection)
      yield* comfy.greeted
      yield* TestClock.adjust("1 second")
      yield* comfy.dropSockets
      yield* TestClock.adjust("1 second")
      assert.isFalse(yield* Deferred.await(given))
    }).pipe(Effect.scoped)
  )
})

describe("A WebSocket with closeAfter", () => {
  const closeAfter = { closeAfter: "10 seconds", probeAfter: false } as const

  it.effect("stays while someone listens and that long after, then opens for the next to listen", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make(closeAfter)
      const states = yield* comfy.states
      // Two at once, then another within the time.
      yield* Effect.scoped(Effect.all([comfy.greeted, comfy.connection.events]))
      yield* TestClock.adjust("9 seconds")
      yield* Effect.scoped(Effect.andThen(comfy.connection.events, TestClock.adjust("1 minute")))
      yield* TestClock.adjust("9 seconds")
      assert.deepStrictEqual(yield* Queue.takeAll(states), [connecting, connected])
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Queue.takeAll(states), [idle])
      yield* Effect.scoped(comfy.greeted)
      assert.deepStrictEqual(yield* Queue.takeAll(states), [connecting, connected])
      assert.strictEqual((yield* comfy.counts).sockets, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("is closed before another opens, however long its onDisconnect hook takes", () =>
    Effect.gen(function* () {
      const hookEnds = yield* Latch.make(false)
      const comfy = yield* ScriptedComfy.make(closeAfter, { onDisconnect: hookEnds.await })
      const states = yield* comfy.states
      yield* Effect.scoped(comfy.greeted)
      yield* TestClock.adjust("10 seconds")
      const next = yield* Effect.forkChild(Effect.scoped(comfy.greeted))
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual((yield* comfy.counts).sockets, 1)
      yield* hookEnds.open
      yield* Fiber.join(next)
      assert.deepStrictEqual(yield* Queue.takeAll(states), [connecting, connected, idle, connecting, connected])
    }).pipe(Effect.scoped)
  )
})

describe("The fiber of the WebSocket", () => {
  it.effect("is no part of the call that opens it: not of its trace, nor of its log", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const log = keepingLog()
      const comfy = yield* ScriptedComfy.make({}, { onConnect: Effect.void.pipe(Effect.withSpan("hook")) }).pipe(
        Effect.withSpan("the layer"),
        Effect.withTracer(tracer),
        log.keep
      )
      yield* comfy.greeted.pipe(
        Effect.withSpan("the call"),
        Effect.withTracer(tracer),
        Effect.annotateLogs({ caller: "one of many" })
      )
      yield* ScriptedComfy.silence()
      yield* comfy.answerProbes(Network.refused)
      yield* ScriptedComfy.silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 2 })
      // The probes make no span at all, and a hook's has none above it.
      assert.deepStrictEqual(
        Array.map(spans, ({ name, parent }) => [name, Option.isSome(parent)]),
        [
          ["the layer", false],
          ["the call", false],
          ["hook", false],
          ["hook", false]
        ]
      )
      assert.lengthOf(log.lines, 1)
      assert.include(log.lines[0], "ComfyUI WebSocket closed; reconnecting")
      assert.notInclude(log.lines[0], "one of many")
    }).pipe(Effect.scoped)
  )
})

// Over a real network, as Node's WebSocket behaves.
layer(FakeComfyNode, { buildPerTest: true })("A connection over a network", (test) => {
  test.effect("asks for previews with metadata on each socket, and opens another when one drops", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const { events: subscribe } = yield* ComfyConnection.ComfyConnection
      const events = yield* subscribe
      assert.deepStrictEqual(yield* PubSub.takeBetween(events, 2, 2), [
        ComfyEvents.ServerEvent.cases.Connected.make({}),
        ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 0 })
      ])
      yield* TestClock.adjust("1 second")
      yield* fake.dropSockets
      yield* Effect.repeat(PubSub.take(events), { until: (event) => ComfyEvents.ServerEvent.guards.Connected(event) })
      const hellos = yield* Stream.runHead(Stream.filter(fake.hellos, (all) => all.length === 2))
      assert.deepStrictEqual(hellos, Option.some([ComfyEvents.featureFlags, ComfyEvents.featureFlags]))
    }).pipe(Effect.scoped)
  )
})

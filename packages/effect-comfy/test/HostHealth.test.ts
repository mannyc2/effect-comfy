/**
 * A host's probes: `/healthz`, whether it runs, and `/readyz`, whether its
 * ComfyUI takes work. A load balancer that restarts or skips the wrong host
 * goes by them.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Fiber, Latch, Layer, MutableRef, Option, Ref, Schedule, Stream, String } from "effect"
import { HttpClient } from "effect/http"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyConnection } from "../src/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { openHost } from "./hosts.ts"
import { refusedSocket } from "./network.ts"

type Connection = ComfyConnection.ComfyConnection["Service"]

const { guards } = ComfyConnection.ConnectionState

// A host on `connection`, or on the test's fake, with the status of its probes.
const probed = Effect.fnUntraced(function* (connection?: Connection) {
  const { send } = yield* openHost({ healthEndpoints: true }, connection === undefined ? {} : { connection })
  return {
    healthz: send("GET", "/healthz"),
    readyz: send("GET", "/readyz"),
    ready: Effect.map(send("GET", "/readyz"), ({ status }) => status)
  }
})

// The test's connection, but with `asked` around each check of whether ComfyUI answers.
const checking = (
  asked: <A, E>(answer: Effect.Effect<A, E>) => Effect.Effect<A, E>
): Effect.Effect<Connection, never, ComfyConnection.ComfyConnection> =>
  Effect.map(ComfyConnection.ComfyConnection, (connection) => ({
    ...connection,
    http: HttpClient.transform(connection.http, (answer, request) =>
      String.endsWith(request.url, "/api/system_stats") ? asked(answer) : answer
    )
  }))

layer(FakeComfyNode, { buildPerTest: true })("A host's probes", (test) => {
  test.effect("are off unless asked for", () =>
    Effect.gen(function* () {
      const { send } = yield* openHost()
      assert.strictEqual((yield* send("GET", "/healthz")).status, 404)
      assert.strictEqual((yield* send("GET", "/readyz")).status, 404)
    }).pipe(Effect.scoped)
  )

  test.effect("tell anyone that it runs and that ComfyUI answers, and no more", () =>
    Effect.gen(function* () {
      const { healthz, readyz } = yield* probed()
      assert.deepStrictEqual(yield* (yield* healthz).json, { status: "ok", backends: 1 })
      assert.deepStrictEqual(yield* (yield* readyz).json, { status: "ready", ready: 1, total: 1 })
    }).pipe(Effect.scoped)
  )

  test.effect("tell a host that runs from a ComfyUI that is not there", () =>
    Effect.gen(function* () {
      const nowhere = yield* Layer.build(ComfyConnection.layer({ baseUrl: new URL("http://127.0.0.1:1") }))
      const { healthz, readyz } = yield* probed(Context.get(nowhere, ComfyConnection.ComfyConnection))
      assert.strictEqual((yield* healthz).status, 200)
      const unready = yield* readyz
      assert.strictEqual(unready.status, 503)
      assert.strictEqual(unready.headers["content-type"], "application/problem+json")
    }).pipe(Effect.scoped)
  )

  test.effect("wait two seconds for a ComfyUI that hangs, and only to say whether it is ready", () =>
    Effect.gen(function* () {
      const asked = yield* Latch.make(false)
      const { healthz, ready } = yield* probed(yield* checking(() => Effect.andThen(asked.open, Effect.never)))
      const waiting = yield* Effect.forkChild(ready)
      yield* asked.await
      assert.strictEqual((yield* healthz).status, 200)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual(yield* Fiber.join(waiting), 503)
    }).pipe(Effect.scoped)
  )

  test.effect("ask ComfyUI once every five seconds, however often they are asked", () =>
    Effect.gen(function* () {
      const checks = yield* Ref.make(0)
      const { healthz, ready } = yield* probed(
        yield* checking((answer) =>
          Effect.andThen(
            Ref.update(checks, (n) => n + 1),
            answer
          )
        )
      )
      yield* healthz
      assert.strictEqual(yield* Ref.get(checks), 0)
      const together = yield* Effect.all(
        Array.makeBy(3, () => ready),
        { concurrency: 3 }
      )
      assert.deepStrictEqual([...together, yield* ready], [200, 200, 200, 200])
      assert.strictEqual(yield* Ref.get(checks), 1)
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* ready, 200)
      assert.strictEqual(yield* Ref.get(checks), 2)
    }).pipe(Effect.scoped)
  )

  // A load balancer sends no calls to a host that is not ready, and only a call would open the socket again.
  test.effect("open a WebSocket that gave up again, and are not ready until it connects", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const webSocket = yield* Socket.WebSocketConstructor
      const open = MutableRef.make(false)
      const built = yield* Layer.build(
        ComfyConnection.layer({
          baseUrl,
          reconnect: Schedule.max([Schedule.spaced("10 seconds"), Schedule.recurs(1)])
        }).pipe(
          Layer.provide(
            Layer.succeed(Socket.WebSocketConstructor, (url, options) =>
              MutableRef.get(open) ? webSocket(url, options) : refusedSocket
            )
          )
        )
      )
      const connection = Context.get(built, ComfyConnection.ComfyConnection)
      const reaches = (isIt: (state: ComfyConnection.ConnectionState) => boolean) =>
        Stream.runHead(Stream.filter(connection.state, (state) => isIt(state)))
      const { ready } = yield* probed(connection)
      // One that no call has opened yet is no fault.
      assert.strictEqual(yield* ready, 200)

      const opening = yield* Effect.forkChild(Effect.flip(Effect.scoped(connection.events)))
      yield* reaches((state) => guards.Connecting(state))
      yield* Effect.repeat(Effect.andThen(TestClock.adjust("10 seconds"), Stream.runHead(connection.state)), {
        until: (state) => Option.exists(state, (current) => guards.GaveUp(current)),
        times: 20
      })
      yield* Fiber.join(opening)
      assert.strictEqual(yield* ready, 503)

      yield* reaches((state) => guards.Connecting(state))
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* ready, 503)

      MutableRef.set(open, true)
      yield* TestClock.adjust("5 seconds")
      yield* reaches((state) => guards.Connected(state))
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* ready, 200)
    }).pipe(Effect.scoped)
  )
})

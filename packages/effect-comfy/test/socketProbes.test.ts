/**
 * Whether a WebSocket that says nothing still works: a connection asks ComfyUI
 * for its queue, and opens a new socket when this one missed something.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Deferred, Effect, PubSub } from "effect"
import { TestClock } from "effect/testing"
import { ComfyEvents } from "../src/index.ts"
import * as Network from "./network.ts"
import * as ScriptedComfy from "./scriptedComfy.ts"
import { silence } from "./scriptedComfy.ts"

describe("A silent WebSocket", () => {
  it.effect("is probed after 30 seconds, counted from when it last spoke, and kept while the queue agrees", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* TestClock.adjust("29 seconds")
      assert.deepStrictEqual(yield* comfy.counts, { probes: 0, sockets: 1 })
      yield* silence(1)
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 1 })
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 1 })
      // It hears of a prompt queued through the connection, and of its end.
      yield* comfy.queuePrompt
      yield* TestClock.adjust("10 seconds")
      yield* comfy.setQueue(0)
      yield* TestClock.adjust("29 seconds")
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 1 })
      yield* silence(1)
      assert.deepStrictEqual(yield* comfy.counts, { probes: 3, sockets: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("is not probed while it speaks, though it says only what a custom node sends", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* Effect.repeat(Effect.andThen(TestClock.adjust("20 seconds"), comfy.chatter), { times: 3 })
      assert.deepStrictEqual(yield* comfy.counts, { probes: 0, sockets: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("is never probed with probeAfter false", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ probeAfter: false })
      yield* comfy.greeted
      yield* comfy.cutOff
      yield* comfy.setQueue(1)
      yield* TestClock.adjust("10 minutes")
      assert.deepStrictEqual(yield* comfy.counts, { probes: 0, sockets: 1 })
    }).pipe(Effect.scoped)
  )
})

describe("A WebSocket that a probe finds behind", () => {
  // Two probes in a row have to: the first may have beaten the status message.
  it.effect("is replaced when the next finds it so too, and the new one tells the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      const events = yield* comfy.greeted
      yield* comfy.cutOff
      yield* comfy.setQueue(1)
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 1 })
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 2 })
      assert.deepStrictEqual(yield* PubSub.takeBetween(events, 2, 2), [
        ComfyEvents.ServerEvent.cases.Connected.make({}),
        ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 1 })
      ])
      assert.strictEqual(yield* comfy.connection.connects, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("is replaced for a prompt of the connection it missed, though the queue is back to its length", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* TestClock.adjust("10 seconds")
      yield* comfy.cutOff
      yield* comfy.queuePrompt
      yield* comfy.setQueue(0)
      yield* silence(20)
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 1 })
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 2 })
    }).pipe(Effect.scoped)
  )

  it.effect("is kept when its status message comes after all", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* comfy.setQueueUntold(1)
      yield* silence()
      yield* comfy.tell
      yield* silence()
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 3, sockets: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("needs two more probes once it has said something, whatever that was", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* comfy.setQueueUntold(1)
      yield* silence()
      yield* TestClock.adjust("10 seconds")
      yield* comfy.chatter
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 1 })
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 3, sockets: 2 })
    }).pipe(Effect.scoped)
  )
})

describe("The answer to a probe", () => {
  // A proxy's error, whose connection is reset before the end of its page.
  const brokenProxyError: Network.Route = {
    isCut: true,
    answer: (request, passed) => Network.cutShort.answer(request, Network.proxyError(502).answer(request, passed))
  }

  it.effect.each([
    ["nothing listens", Network.refused] as const,
    ["a proxy's error that breaks off", brokenProxyError] as const,
    ...Array.map([408, 429, 500, 502, 503, 504], (status) => [`status ${status}`, Network.proxyError(status)] as const)
  ])("opens a new WebSocket at once when it is that ComfyUI cannot answer: %s", ([, route]) =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* comfy.answerProbes(route)
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 2 })
    }).pipe(Effect.scoped)
  )

  it.effect("opens a new WebSocket when it has not come within the connect timeout", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make({ connectTimeout: "5 seconds" })
      yield* comfy.greeted
      yield* comfy.answerProbes(Network.silent)
      yield* TestClock.adjust("34 seconds")
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 1 })
      yield* silence(1)
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 2 })
    }).pipe(Effect.scoped)
  )

  // The socket is behind each time, but no answer says so.
  it.effect.each([
    ["a server without the route", Network.proxyError(404)],
    ["a server that asks for a login", Network.proxyError(401)],
    ["a page", Network.signInPage]
  ] as const)("changes nothing when it says nothing of the queue: %s", ([, route]) =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      yield* comfy.cutOff
      yield* comfy.setQueue(1)
      yield* comfy.answerProbes(route)
      yield* silence()
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 2, sockets: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("changes nothing when the WebSocket spoke while it was on its way", () =>
    Effect.gen(function* () {
      const comfy = yield* ScriptedComfy.make()
      yield* comfy.greeted
      // ComfyUI never answers this probe, and the socket speaks meanwhile.
      yield* comfy.answerProbes(Network.silent)
      yield* TestClock.adjust("30 seconds")
      yield* comfy.chatter
      yield* silence(10)
      assert.deepStrictEqual(yield* comfy.counts, { probes: 1, sockets: 1 })
      // The socket hears of one change while this probe runs, which finds another.
      const answer = yield* Deferred.make<void>()
      yield* comfy.answerProbes(Network.passesAfter(Deferred.await(answer)))
      yield* TestClock.adjust("30 seconds")
      yield* comfy.setQueue(3)
      yield* comfy.setQueueUntold(4)
      yield* Deferred.succeed(answer, undefined)
      yield* silence(0)
      // That one did not count, or this would be the second to find it behind.
      yield* comfy.answerProbes(Network.passes)
      yield* silence()
      assert.deepStrictEqual(yield* comfy.counts, { probes: 3, sockets: 1 })
    }).pipe(Effect.scoped)
  )
})

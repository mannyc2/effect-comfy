/**
 * Runs over a network that fails. `ComfyClient` in the context reaches
 * ComfyUI all along, and tells what became of a prompt meanwhile. The test
 * clock moves only when a test moves it.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Latch, Layer, Queue } from "effect"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyEvents, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import * as Network from "../network.ts"
import {
  cancelled,
  Env,
  inBackground,
  names,
  nothingCancelled,
  postedIds,
  untilIdle,
  waitFor,
  workflow
} from "../runs.ts"
import { probesAgainIn } from "../scriptedComfy.ts"

const { guards } = ComfyEvents.ServerEvent

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

// A run whose prompt waits in ComfyUI's queue, over a network that the test
// then cuts. `finish` lets the prompt run, and waits until it is over.
const waiting = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const fake = yield* FakeComfy.Fake
  const network = yield* Network.cuttable
  const promptId = yield* ComfySchema.randomPromptId
  const run = network.comfy("Run", { workflow: workflow("Waits"), promptId })
  const events = yield* inBackground(run)
  yield* Queue.take(events)
  return {
    ...network,
    promptId,
    run,
    events,
    /** Cuts or restores the network, and closes the sockets that are open. */
    dropTo: (next: Network.Network) => Effect.andThen(network.reach(next), fake.dropSockets),
    finish: Effect.andThen(fake.release, untilIdle(comfy))
  }
})

layer(Env, { buildPerTest: true })("A run whose socket is lost", (it) => {
  it.effect("ends once the socket is back, though the prompt finished without it", () =>
    Effect.gen(function* () {
      const { dropTo, events, finish, reach } = yield* waiting
      yield* dropTo({ http: Network.passes, sockets: false })
      yield* finish
      yield* reach(Network.up)
      // The socket is back within a second, too soon for a check without events.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(names(yield* Queue.collect(events)), ["Succeeded"])
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
    }).pipe(Effect.scoped)
  )

  it.effect("ends without one, by asking every 5 seconds, also past a question that is refused", () =>
    Effect.gen(function* () {
      const { dropTo, events, failed, finish, reach } = yield* waiting
      yield* dropTo(Network.down)
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* failed, ["/api/queue"])
      yield* reach({ http: Network.passes, sockets: false })
      yield* finish
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(names(yield* Queue.collect(events)), ["Succeeded"])
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
    }).pipe(Effect.scoped)
  )

  it.effect("ends though nothing reports the socket closed, once a probe finds it behind", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const sockets = yield* Network.deafenedSockets
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provideMerge(ComfyConnection.layer({ baseUrl, probeAfter: "2 seconds" })),
          Layer.provide(Layer.succeed(Socket.WebSocketConstructor, sockets.constructor))
        )
      )
      const connection = Context.get(context, ComfyConnection.ComfyConnection)
      const seen = yield* connection.events
      const probing = Context.get(context, ComfyClient.ComfyClient)
      const run = yield* inBackground(probing("Run", { workflow: workflow("Waits") }))
      yield* Queue.take(run)
      yield* waitFor(seen, (event) => guards.Status(event) && event.queueRemaining === 1)
      // The prompt runs and ends while the socket hears nothing: it still says one prompt is queued.
      yield* sockets.deafen
      yield* fake.release
      yield* untilIdle(comfy)
      yield* TestClock.adjust("2 seconds")
      yield* probesAgainIn(2)
      yield* TestClock.adjust("2 seconds")
      assert.deepStrictEqual(names(yield* Queue.collect(run)), ["Succeeded"])
      assert.strictEqual(yield* connection.connects, 2)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("A run that ComfyUI stops answering", (it) => {
  it.effect("fails after 30 seconds, and leaves the prompt to a run with the same id", () =>
    Effect.gen(function* () {
      const { dropTo, events, failed, finish, promptId, reach, run } = yield* waiting
      yield* dropTo(Network.down)
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(events)), unreachable)
      // It only asked for the prompt: it did not try to cancel it.
      assert.deepStrictEqual(Array.dedupe(yield* failed), ["/api/queue"])

      yield* reach(Network.up)
      yield* finish
      const again = yield* inBackground(run)
      // The socket tries again.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(names(yield* Queue.collect(again)), ["Succeeded"])
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt too when the caller only has the id that Queued gave", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const network = yield* Network.cuttable
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits") }))
      const { promptId } = yield* Queue.take(run)
      yield* network.reach(Network.down)
      yield* (yield* FakeComfy.Fake).dropSockets
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), unreachable)
      assert.deepStrictEqual((yield* comfy("GetQueue")).pending, [
        ComfySchema.QueueEntry.make({ promptId, queueNumber: 0 })
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("fails though the socket stays open, as that of a ComfyUI that hangs", () =>
    Effect.gen(function* () {
      const { events, failed, reach } = yield* waiting
      yield* reach({ http: Network.silent, sockets: true })
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(events)), unreachable)
      // One question, left without an answer until the 30 seconds were up.
      assert.deepStrictEqual(yield* failed, ["/api/queue"])
    }).pipe(Effect.scoped)
  )

  it.effect("fails though events keep coming, through a proxy that passes only the socket", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { connection, events, reach } = yield* waiting
      const seen = yield* connection.events
      yield* reach({ http: Network.proxyError(502), sockets: true })
      // Another client queues a prompt every 4 seconds, and each queue change reaches the socket.
      const another = Effect.gen(function* () {
        yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
        yield* waitFor(seen, (event) => guards.Status(event))
        yield* TestClock.adjust("4 seconds")
      })
      yield* Effect.repeat(another, { times: 9 })
      const failed = yield* Effect.flip(Queue.collect(events))
      assert.instanceOf(failed, ComfyError.ComfyRequestError)
      assert.strictEqual(failed.status, 502)
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("A run that asks for its prompt just as it finishes", (it) => {
  // The first question is held at `path` until the prompt is over.
  it.effect.each<readonly [path: string]>([["/api/queue"], ["/api/history/"]])(
    "ends with it, and sends the events that came first: held at %s",
    ([path]) =>
      Effect.gen(function* () {
        const fake = yield* FakeComfy.Fake
        const network = yield* Network.cuttable
        const seen = yield* network.connection.events
        const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Busy") }))
        assert.deepStrictEqual(names(yield* Queue.takeN(run, 7)), [
          "Queued 0",
          "Started",
          "Cached",
          "ProgressState 1",
          "Executing 3",
          "ProgressState 1",
          "Progress 1/2"
        ])
        const over = yield* Latch.make()
        yield* network.reach({ http: Network.only(path, Network.passesAfter(over.await)), sockets: true })
        yield* TestClock.adjust("5 seconds")
        yield* fake.release
        yield* waitFor(seen, (event) => guards.Executing(event) && event.nodeId === null)
        yield* over.open
        assert.deepStrictEqual(names(yield* Queue.collect(run)), [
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
})

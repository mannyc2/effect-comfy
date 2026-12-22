import { assert, describe, it, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Effect,
  Fiber,
  Formatter,
  Latch,
  Layer,
  Option,
  Predicate,
  Queue,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyEvents, type ComfySchema } from "../../src/index.ts"
import { ComfyHttp, layer as layerHttp } from "../../src/internal/http.ts"
import { afterBacklog, layer as layerLogs, Logs } from "../../src/internal/logs.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"

// Runs a stream in the background: its elements, then how it ended, come through the queue.
const inBackground = <A, E>(stream: Stream.Stream<A, E>) => Stream.toQueue(stream, { capacity: "unbounded" })

const texts = (entries: ReadonlyArray<ComfySchema.LogEntry>) => Array.map(entries, (entry) => entry.text)

// Waits until the client ids subscribed to the fake's log are `ids`.
const subscribed = (ids: ReadonlyArray<string>) =>
  Effect.flatMap(FakeComfy.Fake, (fake) =>
    Stream.runHead(Stream.filter(fake.logSubscribers, (now) => Array.join(now, " ") === Array.join(ids, " ")))
  )

const entry = (time: string, text: string): ComfySchema.LogEntry => ({ time, text })

describe("afterBacklog", () => {
  it.effect("drops each live write the backlog gave, as many times as it gave it", () =>
    Effect.gen(function* () {
      const backlog = [entry("1", "a\n"), entry("2", "b\n"), entry("2", "b\n")]
      // The same text at another time is another write; a third `b` at the
      // same time is one the backlog did not hold.
      const live = [entry("2", "b\n"), entry("3", "a\n"), entry("2", "b\n"), entry("2", "b\n")]
      assert.deepStrictEqual(
        Array.fromIterable(yield* Stream.runCollect(afterBacklog(backlog, Stream.fromIterable(live)))),
        [...backlog, entry("3", "a\n"), entry("2", "b\n")]
      )
    })
  )
})

layer(FakeComfy.layerClient, { buildPerTest: true })("SubscribeLogs", (test) => {
  test.effect("follows what ComfyUI writes from the time it starts", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { clientId } = yield* ComfyConnection.ComfyConnection
      yield* fake.log("before\n")
      const logs = yield* inBackground(comfy("SubscribeLogs", {}))
      yield* subscribed([clientId])
      yield* fake.log("\u{1b}[32m[INFO]\u{1b}[0m one\n")
      yield* TestClock.adjust("1500 millis")
      yield* fake.log("two\n")
      assert.deepStrictEqual(Array.fromIterable(yield* Queue.takeN(logs, 2)), [
        entry("1970-01-01T00:00:00", "\u{1b}[32m[INFO]\u{1b}[0m one\n"),
        entry("1970-01-01T00:00:01.500000", "two\n")
      ])
    }).pipe(Effect.scoped)
  )

  test.effect("starts with the writes ComfyUI holds, when asked, and gives no write twice", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { clientId } = yield* ComfyConnection.ComfyConnection
      yield* fake.log("one\n")
      yield* fake.log("two\n")
      const logs = yield* inBackground(comfy("SubscribeLogs", { backlog: true }))
      // Written once ComfyUI has the subscription: in the log the stream
      // reads, or after it, or both.
      yield* subscribed([clientId])
      yield* fake.log("three\n")
      yield* fake.log("four\n")
      assert.deepStrictEqual(texts(yield* Queue.takeN(logs, 4)), ["one\n", "two\n", "three\n", "four\n"])
      yield* fake.log("five\n")
      assert.deepStrictEqual(texts(yield* Queue.takeN(logs, 1)), ["five\n"])
    }).pipe(Effect.scoped)
  )

  test.effect("unsubscribes when it is interrupted", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { clientId } = yield* ComfyConnection.ComfyConnection
      const logs = yield* Effect.forkChild(Stream.runDrain(comfy("SubscribeLogs", {})))
      yield* subscribed([clientId])
      yield* Fiber.interrupt(logs)
      assert.deepStrictEqual(yield* subscribed([]), Option.some([]))
    }).pipe(Effect.scoped)
  )

  test.effect("shares one subscription among the streams of a connection, which the last to end gives up", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { clientId } = yield* ComfyConnection.ComfyConnection
      // Each subscription and unsubscription is a change, even one that
      // leaves the subscribers as they were.
      const changes = yield* inBackground(fake.logSubscribers)
      const first = yield* Effect.forkChild(Stream.runDrain(comfy("SubscribeLogs", {})))
      yield* subscribed([clientId])
      yield* fake.log("held\n")
      // The second stream has the subscription once it has read the backlog.
      const second = yield* Stream.runCollect(Stream.take(comfy("SubscribeLogs", { backlog: true }), 1))
      assert.deepStrictEqual(texts(second), ["held\n"])
      yield* Fiber.interrupt(first)
      yield* subscribed([])
      assert.deepStrictEqual(Array.fromIterable(yield* Queue.takeN(changes, 3)), [[], [clientId], []])
      assert.strictEqual(yield* Queue.size(changes), 0)
    }).pipe(Effect.scoped)
  )

  test.effect("subscribes again when its socket connects again", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { clientId } = yield* ComfyConnection.ComfyConnection
      const logs = yield* inBackground(comfy("SubscribeLogs", {}))
      yield* subscribed([clientId])
      // Up for a second, so the socket is opened again as soon as it closes.
      yield* TestClock.adjust("1 second")
      yield* fake.dropSockets
      // Written with no socket open, which ComfyUI loses, and which makes it
      // drop the subscription.
      yield* fake.log("lost\n")
      assert.deepStrictEqual(yield* Stream.runHead(fake.logSubscribers), Option.some([]))
      yield* subscribed([clientId])
      yield* fake.log("back\n")
      assert.deepStrictEqual(texts(yield* Queue.takeN(logs, 1)), ["back\n"])
    }).pipe(Effect.scoped)
  )

  test.effect("is left out of Events", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { clientId } = yield* ComfyConnection.ComfyConnection
      const events = yield* inBackground(comfy("Events", {}))
      const logs = yield* inBackground(comfy("SubscribeLogs", {}))
      yield* subscribed([clientId])
      // ComfyUI logs the prompt before it queues it, so its log comes first.
      const { promptId } = yield* comfy("QueuePrompt", { workflow: Samples.txt2img })
      assert.deepStrictEqual(texts(yield* Queue.takeN(logs, 1)), ["\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"])
      const seen = yield* Stream.runCollect(
        Stream.takeUntil(
          Stream.fromQueue(events),
          (event) => ComfyEvents.ServerEvent.guards.ExecutionSuccess(event) && event.promptId === promptId
        )
      )
      assert.isFalse(Array.some(seen, (event) => ComfyEvents.ServerEvent.guards.Logs(event)))
    }).pipe(Effect.scoped)
  )
})

// ComfyUI's log over a REST API whose subscription requests `answer`, by
// whether each subscribes. `sent` holds them as they are answered.
const logsAnswering = Effect.fnUntraced(function* (answer: (enabled: boolean, nth: number) => Effect.Effect<void>) {
  const sent: Array<boolean> = []
  const asked = yield* SubscriptionRef.make(0)
  const context = yield* Layer.build(
    Layer.fresh(layerLogs).pipe(
      Layer.provide(
        Layer.effect(
          ComfyHttp,
          Effect.map(ComfyHttp, (http) =>
            ComfyHttp.of({
              ...http,
              send: (request) =>
                Effect.gen(function* () {
                  const body = request.body
                  const enabled =
                    Predicate.isTagged(body, "Uint8Array") &&
                    String.includes(new TextDecoder().decode(body.body), "true")
                  const nth = yield* SubscriptionRef.updateAndGet(asked, (count) => count + 1)
                  yield* answer(enabled, nth)
                  sent.push(enabled)
                })
            })
          )
        ).pipe(Layer.provide(layerHttp))
      )
    )
  )
  return {
    logs: Context.get(context, Logs),
    sent,
    untilAsked: (count: number) =>
      Effect.asVoid(Stream.runHead(Stream.filter(SubscriptionRef.changes(asked), (now) => now >= count)))
  }
})

layer(FakeComfy.layerClient, { buildPerTest: true })("Logs", (test) => {
  test.effect("ends subscribed when a stream starts while the last one unsubscribes", () =>
    Effect.gen(function* () {
      const goOn = yield* Latch.make(false)
      const { logs, sent, untilAsked } = yield* logsAnswering((enabled) => (enabled ? Effect.void : goOn.await))
      const first = yield* Effect.forkChild(Stream.runDrain(logs.follow({})))
      yield* untilAsked(1)
      const ending = yield* Effect.forkChild(Fiber.interrupt(first))
      yield* untilAsked(2)
      const second = yield* Effect.forkChild(Stream.runDrain(logs.follow({})))
      yield* Effect.forEach(Array.range(1, 50), () => Effect.yieldNow, { discard: true })
      yield* goOn.open
      yield* Fiber.join(ending)
      yield* untilAsked(3)
      yield* Effect.yieldNow
      assert.deepStrictEqual(sent, [true, false, true])
      yield* Fiber.interrupt(second)
    }).pipe(Effect.scoped)
  )

  test.effect("stops waiting for a ComfyUI that does not answer an unsubscription", () =>
    Effect.gen(function* () {
      const { logs, untilAsked } = yield* logsAnswering((enabled) => (enabled ? Effect.void : Effect.never))
      const following = yield* Effect.forkChild(Stream.runDrain(logs.follow({})))
      yield* untilAsked(1)
      const ending = yield* Effect.forkChild(Fiber.interrupt(following))
      yield* untilAsked(2)
      yield* TestClock.adjust("5 seconds")
      yield* Fiber.join(ending)
    }).pipe(Effect.scoped)
  )

  test.effect("can be interrupted while ComfyUI does not answer the subscription, which it gives up", () =>
    Effect.gen(function* () {
      const { logs, sent, untilAsked } = yield* logsAnswering((enabled) => (enabled ? Effect.never : Effect.void))
      const following = yield* Effect.forkChild(Stream.runDrain(logs.follow({})))
      yield* untilAsked(1)
      yield* Fiber.interrupt(following)
      assert.deepStrictEqual(sent, [false])
    }).pipe(Effect.scoped)
  )
})

// A `logs` message with this data, decoded.
const logsFrame = (data: unknown) => ComfyEvents.decodeFrame(Formatter.formatJson({ type: "logs", data }))

describe("ComfyEvents.decodeFrame", () => {
  it.effect("reads a logs message, without the terminal's size, and drops one it cannot read", () =>
    Effect.sync(() => {
      const entries = [{ t: "2026-12-20T10:00:00.123456", m: "\u{1b}[32m[INFO]\u{1b}[0m got prompt\n" }]
      const decoded = Option.some(
        ComfyEvents.ServerEvent.cases.Logs.make({
          entries: [entry("2026-12-20T10:00:00.123456", "\u{1b}[32m[INFO]\u{1b}[0m got prompt\n")]
        })
      )
      assert.deepStrictEqual(logsFrame({ entries, size: { cols: 80, rows: 24 } }), decoded)
      assert.deepStrictEqual(logsFrame({ entries, size: null }), decoded)
      assert.isTrue(Option.isNone(logsFrame({ entries: [{ t: 1, m: "x" }], size: null })))
      assert.isTrue(Option.isNone(logsFrame({ size: null })))
    })
  )
})

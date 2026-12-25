import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Ref,
  Result,
  Schema,
  Scope,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { HttpClient, HttpClientError, type HttpClientRequest } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyLifecycle } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"

// ComfyUI caches what a node made, so each warm-up workflow has a seed of its own.
const workflow = (classType: string, seed = 1) => ({
  "3": { class_type: classType, inputs: { seed } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const refusal = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED 127.0.0.1:8188" })
  })

const countOf = (urls: ReadonlyArray<string>, path: string) =>
  Array.filter(urls, (url) => String.endsWith(url, path)).length

/**
 * A client of the fake over its connection, which refuses every request while
 * `up` is false, as a ComfyUI that is still starting does, and counts the GET
 * requests for each path.
 */
const startingClient = Effect.fnUntraced(function* (initially: { readonly up: boolean }) {
  const connection = yield* ComfyConnection.ComfyConnection
  const up = yield* Ref.make(initially.up)
  const gets = yield* SubscriptionRef.make<ReadonlyArray<string>>([])
  const http = HttpClient.transform(connection.http, (answer, request) =>
    Effect.andThen(
      request.method === "GET" ? SubscriptionRef.update(gets, (urls) => [...urls, request.url]) : Effect.void,
      Effect.flatMap(Ref.get(up), (answers) => (answers ? answer : Effect.fail(refusal(request))))
    )
  )
  const context = yield* Layer.build(
    // Fresh, or the build would reuse the handlers memoized over the fake's own connection.
    Layer.fresh(ComfyClient.layerFromConnection).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, { ...connection, http }))
    )
  )
  const getsOf = (path: string) => Effect.map(SubscriptionRef.get(gets), (urls) => countOf(urls, path))
  // Waits, without moving the clock, until `count` GET requests for `path` were sent.
  const untilGets = (path: string, count: number) =>
    Effect.asVoid(Stream.runHead(Stream.filter(SubscriptionRef.changes(gets), (urls) => countOf(urls, path) >= count)))
  return { context, up, getsOf, untilGets }
})

// Waits until a WebSocket is open to the fake: from then on, what the fake
// sends every socket (a queue change) reaches the client.
const listening = Effect.flatMap(FakeComfy.Fake, (fake) =>
  Effect.asVoid(Stream.runHead(Stream.filter(fake.clients, (clients) => clients.length > 0)))
)

// Yields, without moving the clock, until a sleep is due more than `millis`
// from now: the next check, set for after the deadline, which is due only once
// the first has ended. A check goes over HTTP, which ends outside the test
// clock's view, so this reads the clock's own record of what sleeps.
const untilSleepBeyond = (millis: number) =>
  Effect.gen(function* () {
    const due = TestClock.testClockWith((clock) =>
      Effect.sync(() => {
        const { timestamp, sleeps } = clock.stateUnsafe()
        return Array.some(sleeps, ([at]) => at > timestamp + millis)
      })
    )
    while (!(yield* due)) {
      yield* Effect.yieldNow
    }
  })

const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail("unexpected error")

const defectOf = <A, E>(exit: Exit.Exit<A, E>): unknown => Result.getOrUndefined(Exit.findDefect(exit))

const submitted = Effect.flatMap(FakeComfy.Fake, (fake) => fake.submittedWorkflows)

layer(FakeComfy.layerClient, { buildPerTest: true })("ComfyLifecycle", (it) => {
  it.effect("is ready at once when ComfyUI answers with the node classes asked for", () =>
    Effect.gen(function* () {
      yield* ComfyLifecycle.waitUntilReady()
      yield* ComfyLifecycle.waitUntilReady({ nodeClasses: ["KSampler", "SaveImage"] })
    })
  )

  it.effect("asks again every interval while nothing answers, and is ready once ComfyUI answers", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: false })
      const ready = yield* Effect.forkChild(
        Effect.provide(ComfyLifecycle.waitUntilReady({ interval: "1 second" }), comfy.context)
      )
      for (let second = 0; second < 3; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.isAtLeast(yield* comfy.getsOf("/api/object_info"), 3)
      yield* Ref.set(comfy.up, true)
      yield* TestClock.adjust("1 second")
      yield* Fiber.join(ready)
    })
  )

  it.effect("fails with NotReady and the last check's error when nothing answers in time", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: false })
      const ready = yield* Effect.forkChild(
        Effect.flip(Effect.provide(ComfyLifecycle.waitUntilReady({ timeout: "5 seconds" }), comfy.context))
      )
      for (let second = 0; second < 5; second++) {
        yield* TestClock.adjust("1 second")
      }
      const error = yield* Fiber.join(ready)
      assert.instanceOf(error, ComfyLifecycle.NotReady)
      assert.isTrue(Duration.Equivalence(error.timeout, Duration.seconds(5)))
      assert.isTrue(Predicate.isTagged(error.lastError?.reason, "ComfyUnreachable"))
      assert.deepStrictEqual(error.missingNodeClasses, [])
      assert.strictEqual(error.message, "ComfyUI was not ready within 5s: ComfyUI could not be reached")
    })
  )

  it.effect("fails with NotReady naming the node classes ComfyUI does not have", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: true })
      const ready = yield* Effect.forkChild(
        Effect.flip(
          Effect.provide(
            ComfyLifecycle.waitUntilReady({
              timeout: "1 minute",
              interval: "1 hour",
              nodeClasses: ["KSampler", "SAM2Segment", "Florence2Run"]
            }),
            comfy.context
          )
        )
      )
      // One check before the deadline, and the next due after it.
      yield* untilSleepBeyond(60_000)
      yield* TestClock.adjust("1 minute")
      const error = yield* Fiber.join(ready)
      assert.deepStrictEqual(error.missingNodeClasses, ["SAM2Segment", "Florence2Run"])
      assert.isUndefined(error.lastError)
      assert.strictEqual(error.message, "ComfyUI answered without the node classes SAM2Segment, Florence2Run within 1m")
    })
  )

  it.effect("dies with InvalidOption for a timeout or interval that is not a finite duration longer than zero", () =>
    Effect.gen(function* () {
      const defects: ReadonlyArray<unknown> = [
        defectOf(yield* Effect.exit(ComfyLifecycle.waitUntilReady({ timeout: 0 }))),
        defectOf(yield* Effect.exit(ComfyLifecycle.waitUntilReady({ interval: Duration.infinity }))),
        defectOf(yield* Effect.exit(ComfyLifecycle.drainWhenIdle({ timeout: -1 })))
      ]
      for (const defect of defects) {
        assert.instanceOf(defect, ComfyConnection.InvalidOption)
      }
    })
  )

  it.effect("warms up with each workflow in turn, run to its end", () =>
    Effect.gen(function* () {
      yield* ComfyLifecycle.warmup([workflow("KSampler", 1), workflow("KSampler", 2)])
      assert.deepStrictEqual(yield* submitted, [workflow("KSampler", 1), workflow("KSampler", 2)])
    })
  )

  it.effect("fails a warm-up as its first run that fails, and runs no more", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(ComfyLifecycle.warmup([workflow("Fails"), workflow("KSampler")]))
      assert.instanceOf(error, ComfyError.RunFailed)
      assert.deepStrictEqual(yield* submitted, [workflow("Fails")])
    })
  )

  it.effect("drains once nothing runs or waits in the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      yield* comfy("QueuePrompt", { workflow: workflow("KSampler") })
      const drain = yield* Effect.forkChild(ComfyLifecycle.drainWhenIdle({ timeout: "1 minute" }))
      yield* (yield* FakeComfy.Fake).release
      yield* Fiber.join(drain)
      assert.deepStrictEqual(yield* comfy("GetQueue"), { running: [], pending: [] })
    })
  )

  it.effect("fails with NotIdle and the queue as it last read it when the queue does not empty in time", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: true })
      const client = Context.get(comfy.context, ComfyClient.ComfyClient)
      const { promptId } = yield* client("QueuePrompt", { workflow: workflow("Busy") })
      const reads = yield* comfy.getsOf("/api/queue")
      // Less than `checkAfter`, so no read of the queue is due before the deadline.
      const drain = yield* Effect.forkChild(
        Effect.flip(Effect.provide(ComfyLifecycle.drainWhenIdle({ timeout: "4 seconds" }), comfy.context))
      )
      yield* comfy.untilGets("/api/queue", reads + 1)
      yield* listening
      // A change to the queue makes the drain read it again, once it has the first read.
      yield* client("QueuePrompt", { workflow: workflow("Waits") })
      yield* comfy.untilGets("/api/queue", reads + 2)
      yield* TestClock.adjust("4 seconds")
      const error = expectError(ComfyLifecycle.NotIdle, yield* Fiber.join(drain))
      assert.deepStrictEqual(
        Array.map(error.queue?.running ?? [], (entry) => entry.promptId),
        [promptId]
      )
      assert.isTrue(String.startsWith(error.message, "ComfyUI's queue did not empty within 4s (1 running, "))
    })
  )

  it.effect("as a layer, waits until ComfyUI is ready, then warms it up", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: false })
      const built = yield* Effect.forkChild(
        Layer.build(
          ComfyLifecycle.layer({ ready: { interval: "1 second" }, warmup: [workflow("KSampler")], drain: false }).pipe(
            Layer.provide(Layer.succeedContext(comfy.context))
          )
        )
      )
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* submitted, [])
      yield* Ref.set(comfy.up, true)
      yield* TestClock.adjust("1 second")
      yield* Fiber.join(built)
      assert.deepStrictEqual(yield* submitted, [workflow("KSampler")])
    })
  )

  it.effect("as a layer, fails to build with NotReady and warms nothing up when ComfyUI is not ready in time", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: false })
      const built = yield* Effect.forkChild(
        Effect.flip(
          Layer.build(
            ComfyLifecycle.layer({ ready: { timeout: "3 seconds" }, warmup: [workflow("KSampler")] }).pipe(
              Layer.provide(Layer.succeedContext(comfy.context))
            )
          )
        )
      )
      for (let second = 0; second < 3; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.instanceOf(yield* Fiber.join(built), ComfyLifecycle.NotReady)
      assert.deepStrictEqual(yield* submitted, [])
    })
  )

  it.effect("as a layer, stops waiting for ComfyUI when it is interrupted", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: false })
      const built = yield* Effect.forkChild(
        Layer.build(ComfyLifecycle.layer().pipe(Layer.provide(Layer.succeedContext(comfy.context))))
      )
      yield* comfy.untilGets("/api/object_info", 1)
      yield* Fiber.interrupt(built)
      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(built)))
    })
  )

  it.effect("as a layer, drains ComfyUI as it is released", () =>
    Effect.gen(function* () {
      const comfy = yield* startingClient({ up: true })
      const client = Context.get(comfy.context, ComfyClient.ComfyClient)
      const scope = yield* Scope.make()
      yield* Layer.buildWithScope(
        ComfyLifecycle.layer({ drain: { timeout: "1 hour" } }).pipe(Layer.provide(Layer.succeedContext(comfy.context))),
        scope
      )
      yield* client("QueuePrompt", { workflow: workflow("Busy") })
      const reads = yield* comfy.getsOf("/api/queue")
      const closed = yield* Ref.make(false)
      const closing = yield* Effect.forkChild(Effect.andThen(Scope.close(scope, Exit.void), Ref.set(closed, true)))
      // The drain has read the queue, with the prompt running, and read it again after a change.
      yield* comfy.untilGets("/api/queue", reads + 1)
      yield* listening
      yield* client("QueuePrompt", { workflow: workflow("KSampler") })
      yield* comfy.untilGets("/api/queue", reads + 2)
      assert.isFalse(yield* Ref.get(closed))
      yield* (yield* FakeComfy.Fake).release
      yield* Fiber.join(closing)
      assert.isTrue(yield* Ref.get(closed))
    })
  )

  it.effect("as a layer told not to drain, is released while ComfyUI is busy", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const scope = yield* Scope.make()
      yield* Layer.buildWithScope(ComfyLifecycle.layer({ drain: false }), scope)
      yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      yield* Scope.close(scope, Exit.void)
      const { running, pending } = yield* comfy("GetQueue")
      assert.strictEqual(running.length + pending.length, 1)
    })
  )
})

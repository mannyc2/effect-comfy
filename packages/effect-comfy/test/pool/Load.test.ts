import { assert, layer } from "@effect/vitest"
import { Array, Effect, Exit, Fiber, Latch, Number, Result, Scope, Stream } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfySchema } from "../../src/index.ts"
import { internalsOf } from "../../src/pool/internal/backendInternals.ts"
import { PoolError } from "../../src/pool/index.ts"
import { only, passesAfter, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openPool, queueOf, Platform } from "../pools.ts"
import { queuedOn } from "../uploads.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

/** A prompt that stays in the queue until the test calls the fake's `release`. */
const waiting = { "1": { class_type: "Waits", inputs: {} } }

/** The numbers of a backend that say how much it has to do. */
const countsOf = ({ backends }: Pool) =>
  Effect.map(backends.snapshot(gpu0), (snapshot) => ({
    queued: queueOf(snapshot),
    inFlight: snapshot.inFlight,
    inFlightQueued: snapshot.inFlightQueued
  }))

/** Starts a run that is read until its prompt is queued, and no further until `read` opens. */
const startRun = Effect.fnUntraced(function* ({ pool }: Pool, workflow = waiting) {
  const queued = yield* Latch.make(false)
  const read = yield* Latch.make(false)
  const run = yield* Effect.forkScoped(
    Stream.runForEach(pool("Run", { workflow }), (event) =>
      ComfySchema.RunEvent.guards.Queued(event) ? Effect.andThen(queued.open, read.await) : Effect.void
    )
  )
  yield* Effect.raceFirst(queued.await, Fiber.join(run))
  return { read, run }
})

const busyWith = (error: unknown) => {
  assert.instanceOf(error, PoolError.NoAvailableBackend)
  return error.reason
}

layer(Platform)("The load of a pool's backends", (test) => {
  test.effect("counts a prompt that QueuePrompt queued from the start, though no WebSocket is open", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 2 }])
      const queue = opened.pool("QueuePrompt", { workflow: waiting })
      yield* queue
      yield* queue
      assert.deepStrictEqual(
        busyWith(yield* Effect.flip(queue)),
        PoolError.NoBackendReason.cases.AllBusy.make({ maxQueueDepth: 2 })
      )
      // From then on ComfyUI says how long its queue is.
      yield* opened.until(gpu0, (snapshot) => queueOf(snapshot) === 2 && snapshot.inFlight === 0)
      yield* Effect.forEach(opened.fakes, ({ release }) => release)
      yield* opened.until(gpu0, (snapshot) => queueOf(snapshot) === 0)
      yield* queue
    })
  )

  test.effect("shares prompts sent one after another between idle backends", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}], { initialProbe: true })
      yield* Effect.forEach([gpu0, gpu1, gpu2], (id) => opened.untilHealth(id, "Healthy"))
      yield* Effect.forEach(Array.range(1, 9), (count) =>
        Effect.andThen(
          opened.pool("QueuePrompt", { workflow: waiting }),
          Stream.runHead(
            Stream.filter(
              opened.backends.changes,
              (all) =>
                Array.every(all, ({ inFlight }) => inFlight === 0) &&
                Number.sumAll(Array.map(all, (snapshot) => queueOf(snapshot))) === count
            )
          )
        )
      )
      const posts = yield* Effect.forEach(opened.fakes, (fake) => fake.posted("/prompt"))
      assert.deepStrictEqual(
        Array.map(posts, (sent) => sent.length),
        [3, 3, 3]
      )
    })
  )

  test.effect("gives a slot back when the WebSocket that would say how long the queue is does not open", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 1 }])
      yield* opened.reach(gpu0, { ...up, sockets: false })
      yield* opened.pool("QueuePrompt", { workflow: waiting })
      assert.deepStrictEqual(yield* countsOf(opened), { queued: 0, inFlight: 1, inFlightQueued: 0 })
      yield* TestClock.adjust("1 minute")
      yield* opened.until(gpu0, ({ inFlight }) => inFlight === 0)
    })
  )

  test.effect("counts a run once, so a backend takes as many as its cap says", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 3 }])
      yield* Effect.forEach([1, 2, 3], (count) =>
        Effect.andThen(
          startRun(opened),
          opened.until(gpu0, (snapshot) => queueOf(snapshot) === count && snapshot.inFlightQueued === count)
        )
      )
      assert.deepStrictEqual(yield* countsOf(opened), { queued: 3, inFlight: 3, inFlightQueued: 3 })
      assert.deepStrictEqual(
        busyWith(yield* Effect.flip(startRun(opened))),
        PoolError.NoBackendReason.cases.AllBusy.make({ maxQueueDepth: 3 })
      )
    })
  )

  test.effect("lets in as many runs started at once as the cap says", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 4 }])
      const runs = yield* Effect.forEach([1, 2, 3, 4, 5, 6], () => Effect.result(startRun(opened)), {
        concurrency: 6
      })
      assert.strictEqual(Array.length(Array.getSuccesses(runs)), 4)
    })
  )

  test.effect("leaves room for the next run once ComfyUI is done, while the last is still read", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 1 }])
      const { read, run } = yield* startRun(opened)
      yield* Effect.forEach(opened.fakes, ({ release }) => release)
      yield* opened.until(gpu0, (snapshot) => queueOf(snapshot) === 0 && snapshot.inFlightQueued === 1)
      // `PoolLifecycle.leave` still waits for it.
      assert.deepStrictEqual(yield* countsOf(opened), { queued: 0, inFlight: 1, inFlightQueued: 1 })
      yield* Effect.scoped(opened.backends.reserve(gpu0))
      yield* read.open
      yield* Fiber.join(run)
      assert.deepStrictEqual(yield* countsOf(opened), { queued: 0, inFlight: 0, inFlightQueued: 0 })
    })
  )

  test.effect("keeps the slots of a backend registered anew from the calls of the one before it", () =>
    Effect.gen(function* () {
      const { backends, dynamic, specs } = yield* openPool([{ maxQueueDepth: 1 }])
      const before = yield* Scope.make()
      yield* Scope.provide(backends.reserve(gpu0), before)
      yield* dynamic.deregister(gpu0)
      yield* Effect.forEach(specs, (spec) => dynamic.register(gpu0, spec))
      yield* backends.reserve(gpu0)
      yield* Scope.close(before, Exit.void)
      assert.strictEqual((yield* backends.snapshot(gpu0)).inFlight, 1)
      assert.isTrue(Result.isFailure(yield* Effect.result(backends.reserve(gpu0))))
    })
  )

  test.effect("keeps the calls of a backend whose connection changes, which still hold it", () =>
    Effect.gen(function* () {
      const { backends, dynamic, specs } = yield* openPool([{}])
      const call = yield* Scope.make()
      yield* Scope.provide(backends.reserve(gpu0), call)
      yield* Effect.forEach(specs, ({ connection }) =>
        dynamic.update(gpu0, { connection: { ...connection, clientId: "another" } })
      )
      assert.strictEqual((yield* backends.snapshot(gpu0)).inFlight, 1)
      yield* Scope.close(call, Exit.void)
      assert.strictEqual((yield* backends.snapshot(gpu0)).inFlight, 0)
    })
  )

  test.effect("shares reservations made at once between backends, and gives all of them back", () =>
    Effect.gen(function* () {
      const { backends } = yield* openPool([{ maxQueueDepth: 2 }, { maxQueueDepth: 2 }, { maxQueueDepth: 2 }])
      const inFlight = Effect.map(backends.snapshots, (all) => Array.map(all, (snapshot) => snapshot.inFlight))
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.forEach(Array.range(1, 6), () => backends.acquireEligible(), { concurrency: 6 })
          assert.deepStrictEqual(yield* inFlight, [2, 2, 2])
          assert.deepStrictEqual(
            busyWith(yield* Effect.flip(backends.acquireEligible())),
            PoolError.NoBackendReason.cases.AllBusy.make({ maxQueueDepth: 2 })
          )
        })
      )
      assert.deepStrictEqual(yield* inFlight, [0, 0, 0])
    })
  )

  test.effect.each<readonly [call: string, send: (pool: Pool["pool"]) => Effect.Effect<boolean>]>([
    ["QueuePrompt", (pool) => Effect.isSuccess(pool("QueuePrompt", { workflow: waiting }))],
    ["Run", (pool) => Effect.isSuccess(Stream.runHead(pool("Run", { workflow: waiting })))]
  ])("has nothing left of a prompt on a backend that refused it, while %s has it queued on the next", ([, send]) =>
    Effect.gen(function* () {
      const openDuration = "60 seconds"
      const opened = yield* openPool([{}, {}], {
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration },
        order: [gpu0, gpu1]
      })
      // A circuit that is half open is offered prompts, and refuses them while its one trial goes on.
      yield* Effect.flip(opened.inCircuit(gpu0, Effect.fail("down")))
      yield* TestClock.adjust(openDuration)
      yield* Effect.forkScoped(opened.inCircuit(gpu0, Effect.never))
      yield* opened.until(gpu0, ({ circuit }) => circuit === "HalfOpen")

      const asked = yield* Latch.make(false)
      const answers = yield* Latch.make(false)
      const held = passesAfter(Effect.andThen(asked.open, answers.await))
      yield* opened.reach(gpu1, { ...up, http: only("/api/prompt", held) })
      const sending = yield* Effect.forkScoped(send(opened.pool))
      yield* asked.await
      assert.deepStrictEqual(
        Array.map(yield* opened.backends.snapshots, ({ inFlight }) => inFlight),
        [0, 1]
      )
      yield* answers.open
      assert.isTrue(yield* Fiber.join(sending))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
    })
  )

  test.effect("gives back every slot that one transaction took", () =>
    Effect.gen(function* () {
      const { backends } = yield* openPool([{}, {}])
      const inFlight = Effect.map(backends.snapshots, (all) => Array.map(all, (snapshot) => snapshot.inFlight))
      const call = yield* internalsOf(backends).startCall
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* call.reserveRanked((plan) =>
            Effect.all([plan(() => Effect.succeed([gpu0, gpu1])), plan(() => Effect.succeed([gpu1]))])
          )
          assert.deepStrictEqual(yield* inFlight, [1, 1])
        })
      )
      assert.deepStrictEqual(yield* inFlight, [0, 0])
    })
  )
})

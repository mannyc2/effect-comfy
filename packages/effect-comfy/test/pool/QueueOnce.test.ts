/**
 * A prompt with an id of its own, which a caller may send again when it doesn't
 * know what became of it: a pool never has it made twice.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Deferred, Effect, Fiber, Layer, Option, Record, Stream } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, PoolError, PoolRouting, PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { defectOf } from "../defects.ts"
import { answers, answersAfter, down, first, lost, only, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openPool, Platform } from "../pools.ts"
import { queuedOn } from "../uploads.ts"

type Client = ComfyPool.PoolClient["Service"]

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")
const sent = { workflow: Samples.txt2img, promptId }
const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img })

const sends = {
  QueuePrompt: (pool: Client) => Effect.asVoid(pool("QueuePrompt", sent)),
  Run: (pool: Client) => Stream.runDrain(pool("Run", sent)),
  RunTemplate: (pool: Client) => Stream.runDrain(pool("RunTemplate", { source, promptId }))
}
const calls = Record.keys(sends)

// A prompt with no backend yet goes to the first.
const order = [gpu0, gpu1]

/** As a ComfyUI answers that has not loaded a node pack yet. */
const lacksItsNodes = answers(
  { error: { type: "missing_node_type", message: "Node not found", details: "", extra_info: {} }, node_errors: {} },
  400
)

/** A client of a pool that shares nothing with its other clients but the pool. */
const clientOf = (backends: ComfyBackends.ComfyBackends["Service"]) =>
  Effect.map(
    Layer.build(ComfyPool.layerClient().pipe(Layer.provide(Layer.succeed(ComfyBackends.ComfyBackends, backends)))),
    (context) => Context.get(context, ComfyPool.PoolClient)
  )

layer(Platform)("A prompt with an id of its own", (test) => {
  test.effect.each(calls)("is queued once by %s, whichever clients of the pool send it, and however often", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order })
      const clients = [
        opened.pool,
        yield* clientOf(opened.backends),
        yield* clientOf({ ...opened.backends, drain: () => Effect.void })
      ]
      // The first to send it goes on to the next backend, where the others must follow it.
      yield* opened.reach(gpu0, { ...up, http: first("/api/prompt", lacksItsNodes) })
      yield* Effect.forEach(clients, (client) => sends[call](client), { concurrency: 3 })
      yield* Effect.forEach(clients, (client) => sends[call](client))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
    })
  )

  test.effect("is queued once among many that are sent at once, and holds no place afterwards", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}])
      const ids = Array.makeBy(5, (n) => ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`))
      yield* Effect.forEach(
        Array.flatten(Array.replicate(ids, 4)),
        (id) => opened.pool("QueuePrompt", { workflow: Samples.txt2img, promptId: id }),
        { concurrency: 20 }
      )
      const queued = Array.flatten(yield* Effect.forEach(opened.fakes, (fake) => fake.posted("/prompt")))
      assert.lengthOf(queued, ids.length)
      // Until the pool has read the queue, it counts what it sent there itself.
      yield* Effect.forEach([gpu0, gpu1, gpu2], (id) => opened.until(id, ({ inFlight }) => inFlight === 0))
    })
  )

  test.effect.each(calls)("is not queued elsewhere by %s while the backend that may have it can't be asked", (call) =>
    Effect.gen(function* () {
      const openDuration = "60 seconds"
      const opened = yield* openPool([{}, {}], {
        breaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration },
        order
      })
      const send = sends[call](opened.pool)
      // Gone as it takes the prompt, so its answer is lost and the prompt can't be looked up.
      yield* opened.reach(gpu0, {
        ...up,
        http: only("/api/prompt", {
          ...lost,
          answer: (request, passed) =>
            lost.answer(
              request,
              Effect.tap(passed, () => opened.reach(gpu0, down))
            )
        })
      })
      assert.instanceOf(yield* Effect.flip(send), ComfyError.ComfyRequestError)
      // A pool that forgot its backend when the circuit refuses it would place it anew the next time.
      assert.instanceOf(yield* Effect.flip(send), PoolError.NoAvailableBackend)
      assert.instanceOf(yield* Effect.flip(send), PoolError.NoAvailableBackend)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])

      yield* opened.reach(gpu0, up)
      yield* TestClock.adjust(openDuration)
      yield* send
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
    })
  )

  test.effect.each(calls)("goes back by %s to the backend that took it as its caller gave up", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order })
      const isTaken = yield* Deferred.make<void>()
      const unanswered = answersAfter(Effect.andThen(Deferred.succeed(isTaken, undefined), Effect.never))
      yield* opened.reach(gpu0, { ...up, http: only("/api/prompt", unanswered) })
      const waiting = yield* Effect.forkChild(sends[call](opened.pool))
      yield* Deferred.await(isTaken)
      yield* Fiber.interrupt(waiting)
      yield* opened.until(gpu0, ({ inFlight }) => inFlight === 0)

      yield* opened.reach(gpu0, up)
      // A new prompt would go to the other.
      yield* opened.backends.drain(gpu0)
      yield* sends[call](opened.pool)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
    })
  )

  test.effect.each(calls)(
    "goes back by %s to a backend that left and joined again, though it was refused meanwhile",
    (call) =>
      Effect.gen(function* () {
        const opened = yield* openPool([{}, {}], { order })
        yield* PoolRouting.withBackend(opened.pool("QueuePrompt", sent), gpu1)
        yield* opened.dynamic.deregister(gpu1)
        const refused = yield* Effect.flip(PoolRouting.withTags(sends[call](opened.pool), ["big"]))
        assert.instanceOf(refused, PoolError.NoAvailableBackend)
        yield* opened.dynamic.register(gpu1, Option.getOrThrow(Array.get(opened.specs, 1)))
        yield* sends[call](opened.pool)
        assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
      })
  )

  test.effect.each(calls)("goes back by %s to its backend, though that takes no new ones", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order })
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", sent), gpu1)
      yield* opened.backends.drain(gpu1)
      yield* sends[call](opened.pool)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
    })
  )
})

/** As a program may write its own: a class, whose methods need their `this`. */
class OwnDirectory {
  readonly #inner: PromptDirectory.PromptDirectory["Service"]
  constructor(inner: PromptDirectory.PromptDirectory["Service"]) {
    this.#inner = inner
  }
  getOrReserve<E, R>(id: ComfySchema.PromptId, choose: Effect.Effect<PoolSchema.BackendId, E, R>) {
    return this.#inner.getOrReserve(id, choose)
  }
  get(id: ComfySchema.PromptId) {
    return this.#inner.get(id)
  }
  set(id: ComfySchema.PromptId, owner: PromptDirectory.PromptOwnerInput) {
    return this.#inner.set(id, owner)
  }
  release(id: ComfySchema.PromptId, backendId: PoolSchema.BackendId) {
    return this.#inner.release(id, backendId)
  }
  evict(id: ComfySchema.PromptId, backendId: PoolSchema.BackendId) {
    return this.#inner.evict(id, backendId)
  }
  recordArtifact(ref: ComfySchema.ImageRef, backendId: PoolSchema.BackendId) {
    return this.#inner.recordArtifact(ref, backendId)
  }
  recordCopy(ref: ComfySchema.ImageRef, version: number, to: PoolSchema.BackendId) {
    return this.#inner.recordCopy(ref, version, to)
  }
  getArtifact(ref: ComfySchema.ImageRef) {
    return this.#inner.getArtifact(ref)
  }
  locateArtifact(ref: ComfySchema.ImageRef) {
    return this.#inner.locateArtifact(ref)
  }
}

layer(Platform)("A pool with a directory of the program's own", (test) => {
  test.effect.each(calls)("places a prompt anew by %s when it is on a backend the pool has no more", (call) =>
    Effect.gen(function* () {
      const memory = Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory)
      const directory = new OwnDirectory(memory)
      const opened = yield* openPool([{}, {}], {
        order,
        directory: Layer.succeed(PromptDirectory.PromptDirectory, PromptDirectory.PromptDirectory.of(directory))
      })
      yield* memory.set(promptId, { backendId: PoolSchema.BackendId.make("gpu-9"), uncertain: false })
      const send = sends[call](opened.pool)
      // As a new prompt, it goes where its caller asks for, or nowhere.
      assert.instanceOf(yield* Effect.flip(PoolRouting.withTags(send, ["big"])), PoolError.NoAvailableBackend)
      yield* send
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
      assert.isTrue(Option.exists(yield* memory.get(promptId), ({ backendId }) => backendId === gpu0))
    })
  )
})

layer(Platform)("A pool made by hand", (test) => {
  test.effect("gets no client, which could not tell what another queues", () =>
    Effect.gen(function* () {
      const { "~effect-comfy/pool/ComfyBackends": _, ...byHand } = (yield* openPool([{}])).backends
      assert.deepStrictEqual(
        yield* defectOf(clientOf(byHand)),
        new ComfyConnection.InvalidOption({
          option: "ComfyBackends",
          value: "a service made by hand",
          expected: "one that a layer of ComfyBackends makes, or a copy of all its members"
        })
      )
    })
  )
})

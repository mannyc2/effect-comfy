import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Fiber, Layer, Option, Stream, SubscriptionRef } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyError, ComfyEvents, type ComfySchema } from "../../src/index.ts"
import { down, passesAfter, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openPool } from "../pools.ts"

const Platform = Layer.merge(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

type Pool = Effect.Success<ReturnType<typeof openPool>>

const waiting = { "1": { class_type: "Waits", inputs: {} } }

/** Leaves prompts in the queue of one ComfyUI, without a word to the pool. */
const fill = ({ on }: Pool, id: typeof gpu0, count = 1) =>
  on(id, ({ QueuePrompt }) => Effect.replicateEffect(QueuePrompt({ workflow: waiting }), count, { discard: true }))

const lengthOf = ({ pending, running }: ComfySchema.Queue) => pending.length + running.length

/** Follows a stream in the background: all it gave so far, and a wait until it gives a value. */
const follow = Effect.fnUntraced(function* <A, E>(stream: Stream.Stream<A, E>) {
  const seen = yield* SubscriptionRef.make<ReadonlyArray<A>>([])
  const fiber = yield* Effect.forkScoped(
    Stream.runForEach(stream, (value) => SubscriptionRef.update(seen, (all) => Array.append(all, value))),
    { startImmediately: true }
  )
  return {
    seen: SubscriptionRef.get(seen),
    /** Waits until the last value is `value`, or the stream fails. */
    until: (value: A) =>
      Effect.raceFirst(
        Stream.runHead(Stream.filter(SubscriptionRef.changes(seen), (all) => Option.contains(Array.last(all), value))),
        Fiber.join(fiber)
      ),
    failure: Effect.flip(Fiber.join(fiber))
  }
})

const lengths = ({ pool }: Pool) => follow(Stream.map(pool("QueueStatus"), (queue) => lengthOf(queue)))

layer(Platform)("A pool's QueueStatus", (test) => {
  test.effect.each([
    ["gpu-0", gpu0, gpu1],
    ["gpu-1", gpu1, gpu0]
  ] as const)(
    "starts with the queue of every backend, though only %s has a prompt and is slow to say so",
    ([, busy, idle]) =>
      Effect.gen(function* () {
        const opened = yield* openPool([{}, {}])
        yield* fill(opened, busy)
        const idleHasSpoken = opened.until(idle, ({ lastSeen }) => lastSeen !== undefined)
        yield* opened.reach(busy, {
          ...up,
          http: passesAfter(Effect.andThen(idleHasSpoken, Effect.replicateEffect(Effect.yieldNow, 200)))
        })
        const { seen, until } = yield* lengths(opened)
        yield* until(1)
        assert.deepStrictEqual(yield* seen, [1])
      })
  )

  test.effect("does not wait for more than a second for one that is slow", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* fill(opened, gpu0)
      yield* opened.reach(gpu1, { ...up, http: passesAfter(Effect.never) })
      const { seen, until } = yield* lengths(opened)
      yield* opened.until(gpu0, ({ queuePending }) => queuePending === 1)
      yield* TestClock.adjust("999 millis")
      assert.deepStrictEqual(yield* seen, [])
      yield* TestClock.adjust("1 millis")
      yield* until(1)
    })
  )

  test.effect("follows the backends that join, leave, and come to name another server", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}])
      yield* fill(opened, gpu0, 1)
      yield* fill(opened, gpu1, 2)
      yield* fill(opened, gpu2, 4)
      const { dynamic, specs } = opened
      yield* Effect.forEach([gpu0, gpu1, gpu2], (id) => dynamic.deregister(id))
      const { seen, until } = yield* lengths(opened)
      yield* until(0)
      yield* dynamic.register(gpu0, specs[0]!)
      yield* until(1)
      yield* dynamic.register(gpu1, specs[1]!)
      yield* until(3)
      yield* dynamic.update(gpu1, specs[2]!)
      yield* until(5)
      yield* dynamic.deregister(gpu0)
      yield* until(4)
      // A change that leaves the server as it is changes nothing.
      yield* dynamic.update(gpu1, { ...specs[2]!, weight: 2 })
      yield* opened.fakes[2]!.release
      yield* until(0)
      // Between two servers of one id, neither counts.
      assert.deepStrictEqual(Array.take(yield* seen, 6), [0, 1, 3, 1, 5, 4])
    })
  )

  test.effect("leaves out a backend that is down until it is up again", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, { connection: { connectTimeout: "2 seconds" } }])
      yield* fill(opened, gpu0, 1)
      yield* fill(opened, gpu1, 2)
      yield* opened.reach(gpu1, down)
      const { until } = yield* lengths(opened)
      yield* opened.until(gpu0, ({ queuePending }) => queuePending === 1)
      yield* TestClock.adjust("1 second")
      yield* until(1)
      yield* TestClock.adjust("1 second")
      yield* opened.reach(gpu1, up)
      yield* opened.backends.probe(gpu1)
      yield* Effect.raceFirst(until(3), Effect.forever(TestClock.adjust("1 second")))
    })
  )

  test.effect("fails once every backend's has failed", () =>
    Effect.gen(function* () {
      const connection = { connectTimeout: "2 seconds" } as const
      const opened = yield* openPool([{ connection }, { connection }])
      yield* Effect.forEach([gpu0, gpu1], (id) => opened.reach(id, down))
      const { failure, seen } = yield* lengths(opened)
      yield* TestClock.adjust("2 seconds")
      assert.instanceOf(yield* failure, ComfyError.ComfyRequestError)
      assert.deepStrictEqual(yield* seen, [])
    })
  )
})

layer(Platform)("A pool's live streams", (test) => {
  test.effect("give the events of a backend that joins later, and say on the cluster's whose they are", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* opened.dynamic.deregister(gpu1)
      const events = yield* follow(
        Stream.map(
          Stream.filter(opened.control("ClusterEvents", {}), ({ event }) =>
            ComfyEvents.ServerEvent.guards.ExecutionStart(event)
          ),
          ({ backendId }) => backendId
        )
      )
      const pooled = yield* follow(
        Stream.map(
          Stream.filter(opened.pool("Events", {}), (event) => ComfyEvents.ServerEvent.guards.ExecutionStart(event)),
          () => "started"
        )
      )
      const queues = yield* follow(
        Stream.map(opened.control("ClusterQueueStatus"), (entries) =>
          Array.join(
            Array.map(entries, ({ backendId, state }) => `${backendId} ${state}`),
            ", "
          )
        )
      )
      const busy = { "1": { class_type: "Busy", inputs: {} } }
      yield* queues.until("")
      yield* opened.dynamic.register(gpu1, opened.specs[1]!)
      yield* opened.untilHealth(gpu1, "Healthy")
      yield* opened.on(gpu1, ({ QueuePrompt }) => QueuePrompt({ workflow: busy }))
      yield* events.until(gpu1)
      yield* pooled.until("started")
      yield* queues.until("gpu-1 running")
      yield* opened.fakes[1]!.release
      yield* queues.until("")
    })
  )
})

/**
 * What `ClusterControl` tells of a pool's backends and their prompts, and does
 * to them: in the program that has the pool, and from another by its host.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Record, Stream } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyError, ComfyEvents, ComfySchema } from "../../src/index.ts"
import { ClusterRpcs, HostSchema } from "../../src/host/index.ts"
import { PoolError, PoolSchema } from "../../src/pool/index.ts"
import { openPoolHost } from "../hosts.ts"
import { listen } from "../listen.ts"
import { answers, down, only, up } from "../network.ts"
import { gpu0, gpu1, nameOf, openPool, Platform } from "../pools.ts"
import { follow, workflow } from "../runs.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const controls = {
  "of a pool in the program": ({ control }: Pool) => Effect.succeed(control),
  "of a host": (pool: Pool) => Effect.flatMap(openPoolHost(pool), (host) => host.control())
}
const kinds = Record.keys(controls)

const idOf = (n: number) => ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)
const [running, pending, finished, unknown] = [idOf(1), idOf(2), idOf(3), idOf(4)]

const circuitBreaker = { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "1 minute" } as const

const trip = Effect.fnUntraced(function* ({ backends, reach, until }: Pool, id: PoolSchema.BackendId) {
  yield* reach(id, down)
  yield* backends.probe(id)
  yield* until(id, ({ circuit }) => circuit === "Open")
})

const prompt = (promptId: ComfySchema.PromptId, classType: string) => ({ workflow: workflow(classType), promptId })

// The queue's entries without the numbers that ComfyUI gives them.
const placesIn = (entries: ReadonlyArray<HostSchema.ClusterQueueEntry>) =>
  Array.map(entries, ({ backendId, promptId, state }) => `${backendId} ${state} ${promptId}`)

const overviews = {
  "the queues": ({ control }: Pool) => control("GetClusterQueue"),
  "the histories": ({ control }: Pool) => control("GetClusterHistory", {}),
  "one backend's history": ({ control }: Pool) => control("GetClusterHistory", { backendId: gpu1 })
}

const whatOf = (event: ComfyEvents.ServerEvent) =>
  ComfyEvents.ServerEvent.guards.Preview(event)
    ? "a preview"
    : ComfyEvents.ServerEvent.guards.Status(event)
      ? "a queue"
      : ComfyEvents.ServerEvent.guards.ExecutionSuccess(event)
        ? "the end"
        : "another"

/** A network through which ComfyUI's statistics are `body`. */
const stats = (body: unknown, status?: number) => ({ ...up, http: only("/api/system_stats", answers(body, status)) })

layer(Platform)("ClusterControl", (test) => {
  test.effect.each(kinds)("%s takes a backend out of use and back into it, and says so to who follows", (kind) =>
    Effect.gen(function* () {
      const control = yield* controls[kind](yield* openPool([{}, {}]))
      const { until } = yield* follow(
        Stream.map(control("WatchBackends"), (all) =>
          Array.join(
            Array.map(all, ({ health, id }) => `${id} ${nameOf(health)}`),
            ", "
          )
        )
      )
      yield* until("gpu-0 Unknown, gpu-1 Unknown")
      yield* control("DrainBackend", { backendId: gpu1 })
      yield* until("gpu-0 Unknown, gpu-1 Draining")
      assert.deepStrictEqual(
        Array.map(yield* control("ListBackends"), ({ health, id }) => [id, nameOf(health)]),
        [
          [gpu0, "Unknown"],
          [gpu1, "Draining"]
        ]
      )
      yield* control("UndrainBackend", { backendId: gpu1 })
      yield* until("gpu-0 Unknown, gpu-1 Unknown")
    }).pipe(Effect.scoped)
  )

  test.effect.each(kinds)("%s says where each prompt is, and of a finished one what it did", (kind) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      yield* pool.on(gpu0, ({ QueuePrompt }) => QueuePrompt(prompt(running, "Busy")))
      yield* pool.on(gpu0, ({ QueuePrompt }) => QueuePrompt(prompt(pending, "KSampler")))
      yield* pool.on(gpu1, ({ Run }) => Stream.runDrain(Run(prompt(finished, "KSampler"))))
      const control = yield* controls[kind](pool)

      const queued = [`gpu-0 running ${running}`, `gpu-0 pending ${pending}`]
      assert.deepStrictEqual(placesIn(yield* control("GetClusterQueue")), queued)
      assert.deepStrictEqual(
        Option.map(yield* Stream.runHead(control("ClusterQueueStatus")), (entries) => placesIn(entries)),
        Option.some(queued)
      )
      const placeOf = (promptId: ComfySchema.PromptId) => control("LocatePrompt", { promptId })
      assert.deepStrictEqual(yield* placeOf(running), { backendId: gpu0, place: "running" })
      assert.deepStrictEqual(yield* placeOf(pending), { backendId: gpu0, place: "pending" })
      assert.deepStrictEqual(yield* placeOf(finished), { backendId: gpu1, place: "finished" })
      const nowhere = yield* Effect.flip(placeOf(unknown))
      assert.instanceOf(nowhere, ComfyError.PromptNotFound)
      assert.strictEqual(nowhere.promptId, unknown)

      const historyOf = (asked: {
        readonly promptId?: ComfySchema.PromptId
        readonly backendId?: PoolSchema.BackendId
      }) =>
        Effect.map(control("GetClusterHistory", asked), (entries) =>
          Array.map(entries, ({ backendId, entry }) => [backendId, entry.promptId])
        )
      assert.deepStrictEqual(yield* historyOf({}), [[gpu1, finished]])
      assert.deepStrictEqual(yield* historyOf({ promptId: finished }), [[gpu1, finished]])
      assert.deepStrictEqual(yield* historyOf({ promptId: unknown }), [])
      assert.deepStrictEqual(yield* historyOf({ backendId: gpu0 }), [])
      assert.deepStrictEqual(yield* historyOf({ backendId: gpu1 }), [[gpu1, finished]])
    }).pipe(Effect.scoped)
  )

  test.effect("gives as many of the newest prompts as asked for, from each backend in turn", () =>
    Effect.gen(function* () {
      const { control, on } = yield* openPool([{}, {}])
      const make = (id: PoolSchema.BackendId, promptId: ComfySchema.PromptId) =>
        on(id, ({ Run }) => Stream.runDrain(Run({ workflow: workflow("KSampler"), promptId })))
      yield* Effect.forEach([idOf(1), idOf(2)], (promptId) => make(gpu0, promptId))
      yield* Effect.forEach([idOf(3), idOf(4)], (promptId) => make(gpu1, promptId))
      const newest = Effect.map(control("GetClusterHistory", { maxItems: 2 }), (entries) =>
        Array.map(entries, ({ backendId, entry }) => `${backendId} ${entry.promptId}`)
      )
      assert.sameMembers(yield* newest, [`gpu-0 ${idOf(2)}`, `gpu-1 ${idOf(4)}`])
      const ofGpu0 = (asked: { readonly promptId?: ComfySchema.PromptId; readonly maxItems?: number }) =>
        Effect.map(control("GetClusterHistory", { backendId: gpu0, ...asked }), (entries) =>
          Array.map(entries, ({ entry }) => entry.promptId)
        )
      assert.deepStrictEqual(yield* ofGpu0({ maxItems: 1 }), [idOf(2)])
      assert.deepStrictEqual(yield* ofGpu0({ promptId: idOf(1) }), [idOf(1)])
    }).pipe(Effect.scoped)
  )

  test.effect.each<readonly [name: keyof typeof overviews, promptId: ComfySchema.PromptId]>([
    ["the queues", pending],
    ["the histories", finished],
    ["one backend's history", finished]
  ])("remembers where the prompts are that %s told it of, and asks no other backend for them", ([name, promptId]) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      const { control, on, reach } = pool
      yield* on(gpu1, ({ Run }) => Stream.runDrain(Run(prompt(finished, "KSampler"))))
      yield* on(gpu1, ({ QueuePrompt }) => QueuePrompt(prompt(running, "Busy")))
      yield* on(gpu1, ({ QueuePrompt }) => QueuePrompt(prompt(pending, "KSampler")))
      yield* overviews[name](pool)
      yield* on(gpu1, ({ CancelQueued }) => CancelQueued({ promptIds: [pending] }))
      yield* on(gpu1, ({ DeleteHistory }) => DeleteHistory({ promptIds: [finished] }))
      yield* reach(gpu0, down)
      // Of a prompt it knew nothing of, it could not say that it is gone.
      assert.instanceOf(yield* Effect.flip(control("LocatePrompt", { promptId })), ComfyError.PromptNotFound)
    }).pipe(Effect.scoped)
  )

  test.effect.each(["DrainBackend", "UndrainBackend", "ResetCircuit"] as const)(
    "wakes what shows the backends after a %s",
    (call) =>
      Effect.gen(function* () {
        const { backends, control } = yield* openPool([{}])
        const { woken } = yield* listen(backends.reactivity, [ClusterRpcs.ReactivityKeys.backends])
        yield* control(call, { backendId: gpu0 })
        assert.deepStrictEqual(yield* woken, { [ClusterRpcs.ReactivityKeys.backends]: 1 })
      }).pipe(Effect.scoped)
  )

  test.effect.each([true, false])("shows the previews of every backend when asked to: %s", (previews) =>
    Effect.gen(function* () {
      const { control, on } = yield* openPool([{}, {}])
      const { seen, until } = yield* follow(
        Stream.map(control("ClusterEvents", { previews }), ({ backendId, event }) => `${backendId} ${whatOf(event)}`)
      )
      yield* until("gpu-1 a queue")
      yield* on(gpu1, ({ QueuePrompt }) => QueuePrompt(prompt(finished, "KSampler")))
      yield* until("gpu-1 the end")
      assert.strictEqual(Array.contains(yield* seen, "gpu-1 a preview"), previews)
    }).pipe(Effect.scoped)
  )

  test.effect("says how each backend is, or in a few words why it can't", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}, {}, {}, {}], { circuitBreaker })
      const { control, reach } = pool
      yield* reach(PoolSchema.BackendId.make("gpu-1"), down)
      yield* trip(pool, PoolSchema.BackendId.make("gpu-2"))
      yield* reach(PoolSchema.BackendId.make("gpu-3"), stats({}, 500))
      yield* reach(PoolSchema.BackendId.make("gpu-4"), stats({ system: "fine" }))
      const said: Record<string, string> = Record.map(yield* control("GetClusterSystemStats"), (result) =>
        HostSchema.BackendStatsResult.match(result, {
          Ok: ({ stats: { system } }) => system.os,
          Unavailable: ({ message }) => message
        })
      )
      assert.deepStrictEqual(said, {
        "gpu-0": "posix",
        "gpu-1": "Backend unreachable",
        "gpu-2": "Circuit open",
        "gpu-3": "HTTP 500",
        "gpu-4": "Invalid backend response"
      })
    }).pipe(Effect.scoped)
  )

  test.effect.each(kinds)("%s closes a circuit at once, for good", (kind) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}], { circuitBreaker })
      const control = yield* controls[kind](pool)
      yield* trip(pool, gpu1)
      yield* control("ResetCircuit", { backendId: gpu1 })
      const circuit = Effect.map(pool.backends.snapshot(gpu1), ({ circuit: state, health }) => [state, nameOf(health)])
      assert.deepStrictEqual(yield* circuit, ["Closed", "Unknown"])
      // The circuit that was open would have let a call through again by now.
      yield* TestClock.adjust("61 seconds")
      assert.deepStrictEqual(yield* circuit, ["Closed", "Unknown"])
    }).pipe(Effect.scoped)
  )

  test.effect.each(kinds)("%s fails as an unreachable ComfyUI does, while no backend can be asked", (kind) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}], { circuitBreaker })
      const control = yield* controls[kind](pool)
      yield* trip(pool, gpu0)
      yield* trip(pool, gpu1)
      for (const error of [
        yield* Effect.flip(control("LocatePrompt", { promptId: unknown })),
        yield* Effect.flip(control("GetClusterQueue")),
        yield* Effect.flip(control("GetClusterHistory", {})),
        yield* Effect.flip(control("GetClusterHistory", { promptId: unknown })),
        yield* Effect.flip(control("GetClusterHistory", { backendId: gpu0 }))
      ]) {
        assert.instanceOf(error, ComfyError.ComfyRequestError)
        assert.instanceOf(error.reason, ComfyError.ComfyUnreachable)
      }
    }).pipe(Effect.scoped)
  )

  test.effect.each(kinds)("%s knows no backend that isn't in the pool, and nothing of an empty one", (kind) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}])
      const control = yield* controls[kind](pool)
      yield* pool.dynamic.deregister(gpu0)
      for (const error of [
        yield* Effect.flip(control("DrainBackend", { backendId: gpu0 })),
        yield* Effect.flip(control("UndrainBackend", { backendId: gpu0 })),
        yield* Effect.flip(control("ResetCircuit", { backendId: gpu0 })),
        yield* Effect.flip(control("GetClusterHistory", { backendId: gpu0 }))
      ]) {
        assert.instanceOf(error, PoolError.UnknownBackend)
        assert.strictEqual(error.backendId, gpu0)
      }
      assert.deepStrictEqual(yield* control("ListBackends"), [])
      assert.deepStrictEqual(yield* control("GetClusterQueue"), [])
      assert.deepStrictEqual(yield* control("GetClusterHistory", {}), [])
      assert.deepStrictEqual(yield* control("GetClusterSystemStats"), {})
    }).pipe(Effect.scoped)
  )
})

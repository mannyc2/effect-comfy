/**
 * Which backend of a host takes a call, by what the caller asks for with it, and
 * what a caller is told when the host doesn't take it.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Formatter, Layer, Order, Record, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyRouter, PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { openPoolHost, rpcOf } from "../hosts.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"
import { queuedOn } from "../uploads.ts"

const protocols = ["websocket", "http"] as const
const render = workflow("KSampler")

// Prefers the backend that an affinity names, and `gpu-0` without one.
const byAffinity = Layer.succeed(
  ComfyRouter.ComfyRouter,
  ComfyRouter.ComfyRouter.of({
    route: (request, candidates) =>
      Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) =>
        Array.sortWith(
          Array.map(eligible, ({ id }) => id),
          (id) => id !== (request.affinityKey ?? gpu0),
          Order.Boolean
        )
      )
  })
)

const ways = {
  names: PoolRouting.withBackend("gpu-1"),
  "asks for by its tag": PoolRouting.withTags(["big"]),
  "has an affinity to": PoolRouting.withAffinity("gpu-1")
}

layer(Platform)("A call to a host of several ComfyUIs", (test) => {
  test.effect.each(Array.cartesian(protocols, Record.keys(ways)))("over %s goes to the one it %s", ([protocol, way]) =>
    Effect.gen(function* () {
      const asking = ways[way]
      const pool = yield* openPool([{}, { tags: [PoolSchema.BackendTag.make("big")] }], { router: byAffinity })
      const comfy = yield* (yield* openPoolHost(pool, { protocol })).poolClient()
      yield* comfy("QueuePrompt", { workflow: render })
      assert.deepStrictEqual(yield* queuedOn(pool), [1, 0])
      yield* asking(comfy("QueuePrompt", { workflow: render }))
      const made = yield* ComfySchema.outputsOf(asking(comfy("Run", { workflow: render })))
      assert.deepStrictEqual(
        Array.map(ComfySchema.imagesOf(made), ({ backend }) => backend),
        [gpu1]
      )
      assert.deepStrictEqual(yield* queuedOn(pool), [1, 2])
    }).pipe(Effect.scoped)
  )
})

layer(Platform)("One ComfyUI of a host, at an address of its own", (test) => {
  test.effect("is there for a client that knows nothing of pools, whatever backend a call names", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      const comfy = yield* (yield* openPoolHost(pool)).client({ token: FakeComfy.token }, rpcOf(gpu1))
      assert.strictEqual((yield* comfy("GetSystemStats")).system.os, "posix")
      yield* comfy("QueuePrompt", { workflow: render }).pipe(PoolRouting.withBackend("gpu-0"))
      assert.deepStrictEqual(yield* queuedOn(pool), [0, 1])
    }).pipe(Effect.scoped)
  )
})

// What a client that knows pools is told, and what any other is, which gets a ComfyUI's status for it.
const assertRefused = (toPool: unknown, toComfy: unknown, expected: PoolError.PoolError, status: number) => {
  assert.isTrue(Equal.equals(toPool, expected), Formatter.format(toPool))
  assert.instanceOf(toComfy, ComfyError.ComfyRequestError)
  assert.strictEqual(toComfy.status, status)
  assert.include(toComfy.message, expected.message)
}

layer(Platform)("A call that a host of several ComfyUIs doesn't take", (test) => {
  test.effect.each(protocols)("is for one it doesn't have, over %s", (protocol) =>
    Effect.gen(function* () {
      const host = yield* openPoolHost(yield* openPool([{}, {}]), { protocol })
      const elsewhere = PoolRouting.withBackend("gpu-9")
      assertRefused(
        yield* Effect.flip(elsewhere((yield* host.poolClient())("GetSystemStats"))),
        yield* Effect.flip(elsewhere((yield* host.client())("GetSystemStats"))),
        new PoolError.UnknownBackend({ backendId: PoolSchema.BackendId.make("gpu-9") }),
        404
      )
    }).pipe(Effect.scoped)
  )

  test.effect.each(protocols)("is about one of them and doesn't say which, over %s", (protocol) =>
    Effect.gen(function* () {
      const host = yield* openPoolHost(yield* openPool([{}, {}]), { protocol })
      assertRefused(
        yield* Effect.flip((yield* host.poolClient())("GetSystemStats")),
        yield* Effect.flip((yield* host.client())("GetSystemStats")),
        new PoolError.BackendRequired({ procedure: "GetSystemStats", availableBackends: [gpu0, gpu1] }),
        400
      )
    }).pipe(Effect.scoped)
  )

  test.effect.each(protocols)("is a run for a tag that none of them has, over %s", (protocol) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      const host = yield* openPoolHost(pool, { protocol })
      const huge = PoolRouting.withTags(["huge"])
      assertRefused(
        yield* Effect.flip(Stream.runDrain(huge((yield* host.poolClient())("Run", { workflow: render })))),
        yield* Effect.flip(Stream.runDrain(huge((yield* host.client())("Run", { workflow: render })))),
        new PoolError.NoAvailableBackend({
          reason: PoolError.NoBackendReason.cases.NoMatchingTags.make({ requiredTags: ["huge"] }),
          backendIds: [gpu0, gpu1]
        }),
        503
      )
      assert.deepStrictEqual(yield* queuedOn(pool), [0, 0])
    }).pipe(Effect.scoped)
  )
})

layer(Platform)("A host with a limit on calls", (test) => {
  test.effect.each(protocols)("refuses those above it, over %s, and says when to try again", (protocol) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}])
      const host = yield* openPoolHost(pool, {
        protocol,
        rateLimit: { limit: 2, window: "1 minute", procedures: ["QueuePrompt"] }
      })
      const comfy = yield* host.poolClient()
      const queue = comfy("QueuePrompt", { workflow: render })
      yield* queue
      yield* queue
      const refused = yield* Effect.flip(queue)
      const tooMany = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({
          status: 429,
          message: "Rate limit exceeded: try again in 30s",
          retryAfterMs: 30_000
        })
      })
      assert.deepStrictEqual(refused, tooMany)
      const elsewhere = yield* Effect.flip(PoolRouting.withBackend(queue, "gpu-9"))
      assert.deepStrictEqual(elsewhere, tooMany, "nor is it told that there is no such backend")
      const toComfy = yield* Effect.flip((yield* host.client())("QueuePrompt", { workflow: render }))
      assert.deepStrictEqual(toComfy, tooMany)
      const pinned = yield* host.poolClient(undefined, rpcOf(gpu0))
      assert.deepStrictEqual(yield* Effect.flip(pinned("QueuePrompt", { workflow: render })), tooMany)
      // Only the procedures it lists are counted.
      yield* comfy("GetSystemStats")
      assert.deepStrictEqual(yield* queuedOn(pool), [2])
      yield* TestClock.adjust("30 seconds")
      yield* queue
    }).pipe(Effect.scoped)
  )
})

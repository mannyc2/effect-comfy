import { assert, describe, it } from "@effect/vitest"
import { Array, Context, Effect, Layer } from "effect"
import { ComfyConnection } from "../../src/index.ts"
import { ComfyRouter, HostError, HostSchema } from "../../src/host/index.ts"

const gpu0 = HostSchema.BackendId.make("gpu-0")
const gpu1 = HostSchema.BackendId.make("gpu-1")
const gpu2 = HostSchema.BackendId.make("gpu-2")
const tagFlux = HostSchema.BackendTag.make("flux")
const tagSdxl = HostSchema.BackendTag.make("sdxl")

const makeSnapshot = (
  id: HostSchema.BackendId,
  overrides: Partial<HostSchema.BackendSnapshot> = {}
): HostSchema.BackendSnapshot => ({
  id,
  health: HostSchema.BackendHealth.cases.Healthy.make({}),
  connection: ComfyConnection.ConnectionState.cases.Connected.make({}),
  weight: 1,
  tags: [],
  queueRunning: 0,
  queuePending: 0,
  inFlight: 0,
  ...overrides
})

const writeReq = (overrides: Partial<ComfyRouter.RoutingRequest> = {}): ComfyRouter.RoutingRequest => ({
  procedure: "Run",
  kind: "write",
  ...overrides
})

describe("ComfyRouter", () => {
  it.effect(
    "filterEligible reports exact NoBackendReason for empty, draining, unhealthy/open, tags, capacity, and VRAM",
    () =>
      Effect.gen(function* () {
        const empty = yield* Effect.flip(ComfyRouter.filterEligible(writeReq(), []))
        assert.instanceOf(empty, HostError.NoAvailableBackend)
        assert.isTrue(HostError.NoBackendReason.guards.EmptyPool(empty.reason))

        const allDraining = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq(), [
            makeSnapshot(gpu0, { health: HostSchema.BackendHealth.cases.Draining.make({}) })
          ])
        )
        assert.isTrue(HostError.NoBackendReason.guards.AllDraining(allDraining.reason))

        const allUnhealthy = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq(), [
            makeSnapshot(gpu0, { health: HostSchema.BackendHealth.cases.Unhealthy.make({ reason: "down" }) }),
            makeSnapshot(gpu1, { circuit: "Open" })
          ])
        )
        assert.isTrue(HostError.NoBackendReason.guards.AllUnhealthy(allUnhealthy.reason))

        const noTags = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq({ requiredTags: [tagFlux] }), [makeSnapshot(gpu0, { tags: [tagSdxl] })])
        )
        assert.isTrue(HostError.NoBackendReason.guards.NoMatchingTags(noTags.reason))

        const allBusy = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq(), [
            makeSnapshot(gpu0, { maxQueueDepth: 2, queueRunning: 1, inFlight: 1 })
          ])
        )
        assert.isTrue(HostError.NoBackendReason.guards.AllBusy(allBusy.reason))

        // Pure reads bypass maxQueueDepth so metadata/image reads succeed while prompt queues are full.
        const readOnFullQueue = yield* ComfyRouter.filterEligible({ procedure: "GetObjectInfo", kind: "read" }, [
          makeSnapshot(gpu0, { maxQueueDepth: 2, queueRunning: 1, inFlight: 1 })
        ])
        assert.deepStrictEqual(
          Array.map(readOnFullQueue, (s) => s.id),
          [gpu0]
        )

        // minVramFree filters low known VRAM while keeping backends with unknown VRAM eligible.
        const vramFiltered = yield* ComfyRouter.filterEligible(writeReq({ minVramFree: 16_000 }), [
          makeSnapshot(gpu0, { vramFree: 8_000 }),
          makeSnapshot(gpu1, { vramFree: 24_000 }),
          makeSnapshot(gpu2)
        ])
        assert.deepStrictEqual(
          Array.map(vramFiltered, (s) => s.id),
          [gpu1, gpu2]
        )
      })
  )

  it.effect("layerLeastLoaded ranks by health, weighted effective load, and higher vramFree", () =>
    Effect.gen(function* () {
      const ctx = yield* Layer.build(ComfyRouter.layerLeastLoaded())
      const router = Context.get(ctx, ComfyRouter.ComfyRouter)

      // Healthy beats Degraded / HalfOpen even when degraded has lower queue depth.
      const healthRanked = yield* router.route(writeReq(), [
        makeSnapshot(gpu0, { health: HostSchema.BackendHealth.cases.Degraded.make({ reason: "reconnecting" }) }),
        makeSnapshot(gpu1, { circuit: "HalfOpen" }),
        makeSnapshot(gpu2, { queueRunning: 2 })
      ])
      assert.strictEqual(healthRanked[0], gpu2)
      assert.strictEqual(healthRanked.length, 3)

      // Weighted load: weight 2 with load 2 (score 1.0) beats weight 1 with load 2 (score 2.0).
      const weighted = yield* router.route(writeReq(), [
        makeSnapshot(gpu0, { weight: 1, queueRunning: 1, inFlight: 1 }),
        makeSnapshot(gpu1, { weight: 2, queueRunning: 1, inFlight: 1 }),
        makeSnapshot(gpu2, { weight: 4, queueRunning: 1, inFlight: 1 })
      ])
      assert.deepStrictEqual(weighted, [gpu2, gpu1, gpu0])

      // Equal effective load breaks ties by higher known vramFree, placing unknown VRAM after known VRAM cleanly.
      const byVram = yield* router.route(writeReq(), [
        makeSnapshot(gpu0, { vramFree: 12_000 }),
        makeSnapshot(gpu1, { vramFree: 48_000 }),
        makeSnapshot(gpu2)
      ])
      assert.deepStrictEqual(byVram, [gpu1, gpu0, gpu2])
    }).pipe(Effect.scoped)
  )

  it.effect("layerLeastLoaded({ powerOfTwoChoices: true }) promotes only the winner and keeps tail load-sorted", () =>
    Effect.gen(function* () {
      const ctx = yield* Layer.build(ComfyRouter.layerLeastLoaded({ powerOfTwoChoices: true }))
      const router = Context.get(ctx, ComfyRouter.ComfyRouter)
      const candidates = [
        makeSnapshot(gpu0, { queueRunning: 5 }),
        makeSnapshot(gpu1, { queueRunning: 1 }),
        makeSnapshot(gpu2, { queueRunning: 0 })
      ]
      for (let i = 0; i < 20; i++) {
        const ranked = yield* router.route(writeReq(), candidates)
        assert.strictEqual(ranked.length, 3)
        // Worst loaded (gpu0, queue 5) can never win a 2-choice sample AND must never be promoted ahead of a lighter GPU!
        assert.notStrictEqual(ranked[0], gpu0)
        assert.strictEqual(ranked[2], gpu0)
        assert.strictEqual(Array.dedupe(ranked).length, 3)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("layerRoundRobin implements smooth weighted round-robin and rolls back inside Effect.tx", () =>
    Effect.gen(function* () {
      const ctx = yield* Layer.build(ComfyRouter.layerRoundRobin)
      const router = Context.get(ctx, ComfyRouter.ComfyRouter)

      const a = HostSchema.BackendId.make("a")
      const b = HostSchema.BackendId.make("b")
      const c = HostSchema.BackendId.make("c")
      const candidates = [
        makeSnapshot(a, { weight: 5 }),
        makeSnapshot(b, { weight: 1 }),
        makeSnapshot(c, { weight: 1 })
      ]

      // NGINX smooth weighted RR sequence for 5:1:1 is [a, a, b, a, c, a, a].
      const picks: Array<HostSchema.BackendId> = []
      for (let i = 0; i < 7; i++) {
        const ranked = yield* router.route(writeReq(), candidates)
        picks.push(ranked[0])
      }
      assert.deepStrictEqual(picks, [a, a, b, a, c, a, a])

      // A failing Effect.tx rolls back the smooth weight update cleanly.
      const failed = yield* Effect.flip(
        Effect.tx(
          Effect.gen(function* () {
            yield* router.route(writeReq(), candidates)
            return yield* Effect.fail("abort" as const)
          })
        )
      )
      assert.strictEqual(failed, "abort")

      // Next 7 picks still follow the exact fresh cycle [a, a, b, a, c, a, a].
      const afterRollback: Array<HostSchema.BackendId> = []
      for (let i = 0; i < 7; i++) {
        const ranked = yield* router.route(writeReq(), candidates)
        afterRollback.push(ranked[0])
      }
      assert.deepStrictEqual(afterRollback, [a, a, b, a, c, a, a])
    }).pipe(Effect.scoped)
  )

  it.effect("layerPinned routes exclusively to the named backend when eligible", () =>
    Effect.gen(function* () {
      const ctx = yield* Layer.build(ComfyRouter.layerPinned(gpu1))
      const router = Context.get(ctx, ComfyRouter.ComfyRouter)

      const ok = yield* router.route(writeReq(), [makeSnapshot(gpu0), makeSnapshot(gpu1)])
      assert.deepStrictEqual(ok, [gpu1])

      const missing = yield* Effect.flip(router.route(writeReq(), [makeSnapshot(gpu0)]))
      assert.isTrue(HostError.NoBackendReason.guards.EmptyPool(missing.reason))

      const draining = yield* Effect.flip(
        router.route(writeReq(), [
          makeSnapshot(gpu0),
          makeSnapshot(gpu1, { health: HostSchema.BackendHealth.cases.Draining.make({}) })
        ])
      )
      assert.isTrue(HostError.NoBackendReason.guards.AllDraining(draining.reason))
    }).pipe(Effect.scoped)
  )
})

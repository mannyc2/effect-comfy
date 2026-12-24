import { assert, describe, it } from "@effect/vitest"
import { Array, Cause, Context, Effect, Exit, HashMap, HashSet, Layer, Option, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { ComfyConnection } from "../../src/index.ts"
import { ComfyBackends, ComfyRouter, PoolError, PoolSchema, PromptDirectory } from "../../src/pool/index.ts"

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")
const gpu2 = PoolSchema.BackendId.make("gpu-2")
const tagFlux = PoolSchema.BackendTag.make("flux")
const tagSdxl = PoolSchema.BackendTag.make("sdxl")

const makeSnapshot = (
  id: PoolSchema.BackendId,
  overrides: Partial<PoolSchema.BackendSnapshot> = {}
): PoolSchema.BackendSnapshot => ({
  id,
  health: PoolSchema.BackendHealth.cases.Healthy.make({}),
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
        assert.instanceOf(empty, PoolError.NoAvailableBackend)
        assert.isTrue(PoolError.NoBackendReason.guards.EmptyPool(empty.reason))

        const allDraining = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq(), [
            makeSnapshot(gpu0, { health: PoolSchema.BackendHealth.cases.Draining.make({}) })
          ])
        )
        assert.isTrue(PoolError.NoBackendReason.guards.AllDraining(allDraining.reason))

        const allUnhealthy = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq(), [
            makeSnapshot(gpu0, { health: PoolSchema.BackendHealth.cases.Unhealthy.make({ reason: "down" }) }),
            makeSnapshot(gpu1, { circuit: "Open" })
          ])
        )
        assert.isTrue(PoolError.NoBackendReason.guards.AllUnhealthy(allUnhealthy.reason))

        const noTags = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq({ requiredTags: [tagFlux] }), [makeSnapshot(gpu0, { tags: [tagSdxl] })])
        )
        assert.isTrue(PoolError.NoBackendReason.guards.NoMatchingTags(noTags.reason))

        const allBusy = yield* Effect.flip(
          ComfyRouter.filterEligible(writeReq(), [
            makeSnapshot(gpu0, { maxQueueDepth: 2, queueRunning: 1, inFlight: 1 })
          ])
        )
        assert.isTrue(PoolError.NoBackendReason.guards.AllBusy(allBusy.reason))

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
        makeSnapshot(gpu0, { health: PoolSchema.BackendHealth.cases.Degraded.make({ reason: "reconnecting" }) }),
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

      const a = PoolSchema.BackendId.make("a")
      const b = PoolSchema.BackendId.make("b")
      const c = PoolSchema.BackendId.make("c")
      const candidates = [
        makeSnapshot(a, { weight: 5 }),
        makeSnapshot(b, { weight: 1 }),
        makeSnapshot(c, { weight: 1 })
      ]

      // NGINX smooth weighted RR sequence for 5:1:1 is [a, a, b, a, c, a, a].
      const picks: Array<PoolSchema.BackendId> = []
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
      const afterRollback: Array<PoolSchema.BackendId> = []
      for (let i = 0; i < 7; i++) {
        const ranked = yield* router.route(writeReq(), candidates)
        afterRollback.push(ranked[0])
      }
      assert.deepStrictEqual(afterRollback, [a, a, b, a, c, a, a])
    }).pipe(Effect.scoped)
  )

  it.effect("layerRoundRobin keeps the place of a backend a call leaves out", () =>
    Effect.gen(function* () {
      const router = Context.get(yield* Layer.build(ComfyRouter.layerRoundRobin), ComfyRouter.ComfyRouter)
      const a = PoolSchema.BackendId.make("a")
      const b = PoolSchema.BackendId.make("b")
      const c = PoolSchema.BackendId.make("c")
      const all = [makeSnapshot(a), makeSnapshot(b), makeSnapshot(c)]
      const first = yield* router.route(writeReq(), all)
      const second = yield* router.route(writeReq(), all)
      // The pool asks about b alone, as it does for the backend holding a write's files.
      yield* router.route(writeReq(), [makeSnapshot(b)])
      const third = yield* router.route(writeReq(), all)
      assert.deepStrictEqual([first[0], second[0], third[0]], [a, b, c])
    }).pipe(Effect.scoped)
  )

  it.effect("layerPinned routes exclusively to the named backend when eligible", () =>
    Effect.gen(function* () {
      const ctx = yield* Layer.build(ComfyRouter.layerPinned(gpu1))
      const router = Context.get(ctx, ComfyRouter.ComfyRouter)

      const ok = yield* router.route(writeReq(), [makeSnapshot(gpu0), makeSnapshot(gpu1)])
      assert.deepStrictEqual(ok, [gpu1])

      const missing = yield* Effect.flip(router.route(writeReq(), [makeSnapshot(gpu0)]))
      assert.isTrue(PoolError.NoBackendReason.guards.EmptyPool(missing.reason))

      const draining = yield* Effect.flip(
        router.route(writeReq(), [
          makeSnapshot(gpu0),
          makeSnapshot(gpu1, { health: PoolSchema.BackendHealth.cases.Draining.make({}) })
        ])
      )
      assert.isTrue(PoolError.NoBackendReason.guards.AllDraining(draining.reason))
    }).pipe(Effect.scoped)
  )

  it.effect(
    "layerConsistentHash preserves checkpoint VRAM affinity regardless of node ids and spills over under load",
    () =>
      Effect.gen(function* () {
        const ctx = yield* Layer.build(ComfyRouter.layerConsistentHash({ maxLoadFactor: 1.25 }))
        const router = Context.get(ctx, ComfyRouter.ComfyRouter)
        const candidates = [makeSnapshot(gpu0), makeSnapshot(gpu1), makeSnapshot(gpu2)]

        const wfA = {
          "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "flux-dev.safetensors" } },
          "9": { class_type: "SaveImage", inputs: { images: ["4", 0] } }
        }
        // Same checkpoint under a different node id must hash to the exact same primary GPU.
        const wfB = {
          "99": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "flux-dev.safetensors" } },
          "100": { class_type: "SaveImage", inputs: { images: ["99", 0] } }
        }

        const first = yield* router.route(writeReq({ workflow: wfA }), candidates)
        const second = yield* router.route(writeReq({ workflow: wfB }), candidates)
        assert.deepStrictEqual(first, second)
        assert.strictEqual(first.length, 3)

        // Explicit x-comfy-affinity overrides workflow extraction.
        const byHeader1 = yield* router.route(writeReq({ affinityKey: "lora:anime-v2" }), candidates)
        const byHeader2 = yield* router.route(writeReq({ affinityKey: "lora:anime-v2" }), candidates)
        assert.deepStrictEqual(byHeader1, byHeader2)

        // Overload the primary GPU for flux-dev -> bounded-loads spills over to the next ring neighbor!
        const primary = first[0]
        const loadedCandidates = Array.map(candidates, (snap) =>
          snap.id === primary ? { ...snap, queueRunning: 4 } : snap
        )
        const spilled = yield* router.route(writeReq({ workflow: wfA }), loadedCandidates)
        assert.notStrictEqual(spilled[0], primary)
        assert.strictEqual(spilled[0], first[1])
        // Still keeps all 3 candidates for failover.
        assert.strictEqual(spilled.length, 3)

        // No affinity key falls back cleanly to least-loaded.
        const noAffinity = yield* router.route(writeReq(), [
          makeSnapshot(gpu0, { queueRunning: 3 }),
          makeSnapshot(gpu1, { queueRunning: 0 })
        ])
        assert.strictEqual(noAffinity[0], gpu1)

        // Single Math.ceil bounded-loads formula: two equal weight-4 GPUs with
        // load 2 on primary and 0 on secondary have limit = ceil(1.25 * 3 * 4 / 8) = 2,
        // so load 2 spills immediately instead of inflating the cap by weight (4x).
        const weightedIdle = [makeSnapshot(gpu0, { weight: 4 }), makeSnapshot(gpu1, { weight: 4 })]
        const weightedBase = yield* router.route(writeReq({ workflow: wfA }), weightedIdle)
        const weightedLoaded = Array.map(weightedIdle, (snap) =>
          snap.id === weightedBase[0] ? { ...snap, queueRunning: 2 } : snap
        )
        const weightedSpilled = yield* router.route(writeReq({ workflow: wfA }), weightedLoaded)
        assert.strictEqual(weightedSpilled[0], weightedBase[1])
      }).pipe(Effect.scoped)
  )

  it.effect("layerConsistentHash falls back cleanly when extractKey returns Option.none() or empty string", () =>
    Effect.gen(function* () {
      const candidates = [makeSnapshot(gpu0, { queueRunning: 3 }), makeSnapshot(gpu1, { queueRunning: 0 })]
      const noneRouter = Context.get(
        yield* Layer.build(ComfyRouter.layerConsistentHash({ extractKey: () => Option.none() })),
        ComfyRouter.ComfyRouter
      )
      const emptyRouter = Context.get(
        yield* Layer.build(ComfyRouter.layerConsistentHash({ extractKey: () => Option.some("   ") })),
        ComfyRouter.ComfyRouter
      )

      // Both ignore empty/none extractKey and fall back to least-loaded when no request affinity exists.
      assert.strictEqual((yield* noneRouter.route(writeReq(), candidates))[0], gpu1)
      assert.strictEqual((yield* emptyRouter.route(writeReq(), candidates))[0], gpu1)

      // Both still honor explicit request.affinityKey deterministically.
      const a = yield* noneRouter.route(writeReq({ affinityKey: "ckpt:hero" }), [
        makeSnapshot(gpu0),
        makeSnapshot(gpu1),
        makeSnapshot(gpu2)
      ])
      const b = yield* emptyRouter.route(writeReq({ affinityKey: "ckpt:hero" }), [
        makeSnapshot(gpu0),
        makeSnapshot(gpu1),
        makeSnapshot(gpu2)
      ])
      assert.deepStrictEqual(a, b)
    }).pipe(Effect.scoped)
  )

  it.effect("layerConsistentHash dies with InvalidOption on invalid baseWeight or maxLoadFactor", () =>
    Effect.gen(function* () {
      const badCases = [
        ComfyRouter.layerConsistentHash({ baseWeight: 0 }),
        ComfyRouter.layerConsistentHash({ baseWeight: 1.5 }),
        ComfyRouter.layerConsistentHash({ maxLoadFactor: 0.5 }),
        ComfyRouter.layerConsistentHash({ maxLoadFactor: Number.NaN })
      ]
      for (const bad of badCases) {
        const exit = yield* Effect.exit(Layer.build(bad))
        assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
        if (Exit.isFailure(exit)) {
          assert.instanceOf(Cause.squash(exit.cause), ComfyConnection.InvalidOption)
        }
      }
    }).pipe(Effect.scoped)
  )

  it.effect("layerCapabilityFilter filters by cached backend capabilities and reports missing node classes", () =>
    Effect.gen(function* () {
      const caps = HashMap.make(
        [gpu0, HashSet.make("KSampler", "SaveImage")],
        [gpu1, HashSet.make("KSampler", "FluxSampler", "SaveImage")]
      )
      const stubBackends = Layer.succeed(
        ComfyBackends.ComfyBackends,
        ComfyBackends.ComfyBackends.of({
          has: () => Effect.succeed(true),
          ids: Effect.succeed([gpu0, gpu1, gpu2]),
          get: (id) => Effect.fail(new PoolError.UnknownBackend({ backendId: id })),
          snapshots: Effect.succeed([]),
          changes: Stream.empty,
          snapshot: (id) => Effect.fail(new PoolError.UnknownBackend({ backendId: id })),
          reserve: () => Effect.void,
          acquireEligible: () => Effect.succeed(gpu0),
          reserveWithPlan: (run) => run(() => Effect.succeed([gpu0] as const)),
          drain: () => Effect.void,
          undrain: () => Effect.void,
          invalidate: () => Effect.void,
          probe: (id) => Effect.fail(new PoolError.UnknownBackend({ backendId: id })),
          reportQueue: () => Effect.void,
          capabilities: Effect.succeed(caps),
          reportCapabilities: () => Effect.void,
          refreshCapabilities: () => Effect.succeed(HashSet.empty()),
          circuitBreaker: Effect.succeedNone,
          reactivity: yield* Reactivity.make,
          circuitKeyFor: (id) => Effect.succeed(`comfy-backend:${id}`),
          resetCircuit: () => Effect.void,
          preview: () => Effect.succeedNone,
          directory: Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory),
          queueGate: () => Effect.succeed(Effect.void),
          copyGate: () => Effect.succeed(Effect.void)
        })
      )

      // unknownBehavior: "exclude" keeps only backends known to support FluxSampler (gpu-1).
      const strictCtx = yield* Layer.build(
        ComfyRouter.layerCapabilityFilter({ unknownBehavior: "exclude" }).pipe(Layer.provide(stubBackends))
      )
      const strictRouter = Context.get(strictCtx, ComfyRouter.ComfyRouter)
      const fluxWorkflow = {
        "1": { class_type: "FluxSampler", inputs: {} },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
      }
      const picked = yield* strictRouter.route(writeReq({ workflow: fluxWorkflow }), [
        makeSnapshot(gpu0),
        makeSnapshot(gpu1),
        makeSnapshot(gpu2)
      ])
      assert.deepStrictEqual(picked, [gpu1])

      // Missing custom node across every backend fails with NoMatchingCapabilities naming the missing class.
      const impossible = yield* Effect.flip(
        strictRouter.route(
          writeReq({
            requiredNodeClasses: ["KSampler", "SuperSecretNode"]
          }),
          [makeSnapshot(gpu0), makeSnapshot(gpu1)]
        )
      )
      assert.instanceOf(impossible, PoolError.NoAvailableBackend)
      assert.isTrue(PoolError.NoBackendReason.guards.NoMatchingCapabilities(impossible.reason))
      if (PoolError.NoBackendReason.guards.NoMatchingCapabilities(impossible.reason)) {
        assert.deepStrictEqual(impossible.reason.missingNodeClasses, ["SuperSecretNode"])
      }

      // Default unknownBehavior: "allow" keeps gpu-2 (unprobed) eligible alongside gpu-1.
      const allowCtx = yield* Layer.build(ComfyRouter.layerCapabilityFilter().pipe(Layer.provide(stubBackends)))
      const allowRouter = Context.get(allowCtx, ComfyRouter.ComfyRouter)
      const allowed = yield* allowRouter.route(writeReq({ workflow: fluxWorkflow }), [
        makeSnapshot(gpu0),
        makeSnapshot(gpu1),
        makeSnapshot(gpu2)
      ])
      assert.isFalse(Option.isSome(Array.findFirst(allowed, (id) => id === gpu0)))
      assert.strictEqual(allowed.length, 2)

      // Split capabilities across known backends: never blames universally supported KSampler.
      const splitCaps = HashMap.make(
        [gpu0, HashSet.make("KSampler", "NodeA")],
        [gpu1, HashSet.make("KSampler", "NodeB")]
      )
      const splitBackends = Layer.succeed(
        ComfyBackends.ComfyBackends,
        ComfyBackends.ComfyBackends.of({
          ...Context.get(yield* Layer.build(stubBackends), ComfyBackends.ComfyBackends),
          capabilities: Effect.succeed(splitCaps)
        })
      )
      const splitRouter = Context.get(
        yield* Layer.build(ComfyRouter.layerCapabilityFilter().pipe(Layer.provide(splitBackends))),
        ComfyRouter.ComfyRouter
      )
      const splitErr = yield* Effect.flip(
        splitRouter.route(writeReq({ requiredNodeClasses: ["KSampler", "NodeA", "NodeB"] }), [
          makeSnapshot(gpu0),
          makeSnapshot(gpu1)
        ])
      )
      assert.instanceOf(splitErr, PoolError.NoAvailableBackend)
      assert.isTrue(PoolError.NoBackendReason.guards.NoMatchingCapabilities(splitErr.reason))
      if (PoolError.NoBackendReason.guards.NoMatchingCapabilities(splitErr.reason)) {
        assert.deepStrictEqual(splitErr.reason.missingNodeClasses, ["NodeA", "NodeB"])
      }

      // Wraps a service-dependent custom base ComfyRouter layer (R !== never).
      class PreferredBackend extends Context.Service<PreferredBackend, PoolSchema.BackendId>()(
        "test/PreferredBackend"
      ) {}
      const customBase = Layer.effect(
        ComfyRouter.ComfyRouter,
        Effect.map(PreferredBackend, (preferred) =>
          ComfyRouter.ComfyRouter.of({
            route: (req, candidates) =>
              Effect.map(ComfyRouter.filterEligible(req, candidates), (eligible) => {
                const ids = Array.map(eligible, (snap) => snap.id)
                return Array.contains(ids, preferred)
                  ? ([preferred, ...Array.filter(ids, (id) => id !== preferred)] as const)
                  : ids
              })
          })
        )
      )
      const wrappedCtx = yield* Layer.build(
        ComfyRouter.layerCapabilityFilter({ base: customBase, unknownBehavior: "exclude" }).pipe(
          Layer.provide(stubBackends),
          Layer.provide(Layer.succeed(PreferredBackend, gpu1))
        )
      )
      const wrappedRouter = Context.get(wrappedCtx, ComfyRouter.ComfyRouter)
      const preferredOrder = yield* wrappedRouter.route(writeReq({ requiredNodeClasses: ["KSampler"] }), [
        makeSnapshot(gpu0),
        makeSnapshot(gpu1)
      ])
      assert.deepStrictEqual(preferredOrder, [gpu1, gpu0])
      const filteredOrder = yield* wrappedRouter.route(writeReq({ workflow: fluxWorkflow }), [
        makeSnapshot(gpu0),
        makeSnapshot(gpu1),
        makeSnapshot(gpu2)
      ])
      assert.deepStrictEqual(filteredOrder, [gpu1])
    }).pipe(Effect.scoped)
  )
})

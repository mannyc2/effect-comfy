/** Which backends a router lets take a call, in which order, and why none can. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Context, Effect, Equal, Formatter, HashMap, HashSet, Layer, Option, Record } from "effect"
import { Reactivity } from "effect/reactivity"
import { ComfyConnection } from "../../src/index.ts"
import { ComfyBackends, ComfyRouter, PoolError, PoolSchema } from "../../src/pool/index.ts"
import { defectOf } from "../defects.ts"
import { gpu0, gpu1, gpu2 } from "../pools.ts"

const { cases: health } = PoolSchema.BackendHealth
const { cases: reason } = PoolError.NoBackendReason
const [flux, sdxl] = [PoolSchema.BackendTag.make("flux"), PoolSchema.BackendTag.make("sdxl")]

const unhealthy = health.Unhealthy.make({ reason: "down" })
const degraded = health.Degraded.make({ reason: "reconnecting" })

type Known = Partial<PoolSchema.BackendSnapshot>
type Candidates = ReadonlyArray<PoolSchema.BackendSnapshot>
type Request = Partial<ComfyRouter.RoutingRequest>

/** Backends `gpu-0`, `gpu-1` and so on, healthy and idle but for what is said of each. */
const gpus = (...known: ReadonlyArray<Known>): Candidates =>
  Array.map(known, (each, index) => ({
    id: PoolSchema.BackendId.make(`gpu-${index}`),
    health: health.Healthy.make({}),
    connection: ComfyConnection.ConnectionState.cases.Connected.make({}),
    weight: 1,
    tags: [],
    queueRunning: 0,
    queuePending: 0,
    inFlight: 0,
    ...each
  }))

const routerOf = <R>(router: Layer.Layer<ComfyRouter.ComfyRouter, never, R>) =>
  Effect.map(Layer.build(router), (context) => {
    const { route } = Context.get(context, ComfyRouter.ComfyRouter)
    return (candidates: Candidates, request: Request = {}) =>
      route({ procedure: "Run", kind: "write", ...request }, candidates)
  })

const assertFailed = (error: PoolError.NoAvailableBackend, expected: PoolError.NoBackendReason, all: Candidates) => {
  const wanted = new PoolError.NoAvailableBackend({ reason: expected, backendIds: Array.map(all, ({ id }) => id) })
  assert.isTrue(Equal.equals(error, wanted), Formatter.format(error))
}

const loading = (checkpoint: string, id = "4") => ({
  [id]: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
  "9": { class_type: "SaveImage", inputs: { images: [id, 0] } }
})

describe("ComfyRouter.filterEligible", () => {
  const filter = (candidates: Candidates, request: Request) =>
    ComfyRouter.filterEligible({ procedure: "Run", kind: "write", ...request }, candidates)

  it.effect.each<
    readonly [when: string, candidates: Candidates, request: Request, expected: PoolError.NoBackendReason]
  >([
    ["there are none", [], {}, reason.EmptyPool.make({})],
    ["all are draining", gpus({ health: health.Draining.make({}) }), {}, reason.AllDraining.make({})],
    [
      "none is healthy, or its circuit is open",
      gpus({ health: unhealthy }, { circuit: "Open" }),
      {},
      reason.AllUnhealthy.make({})
    ],
    [
      "none has every tag",
      gpus({ tags: [sdxl] }, { tags: [flux] }),
      { requiredTags: [sdxl, flux] },
      reason.NoMatchingTags.make({ requiredTags: [sdxl, flux] })
    ],
    [
      "all queues are full, counting calls on their way there",
      gpus({ maxQueueDepth: 2, queueRunning: 1, inFlight: 1 }),
      {},
      reason.AllBusy.make({ maxQueueDepth: 2 })
    ],
    ["none has the memory", gpus({ vramFree: 8_000 }), { minVramFree: 16_000 }, reason.AllBusy.make({})]
  ])("says so when %s", ([, candidates, request, expected]) =>
    Effect.gen(function* () {
      assertFailed(yield* Effect.flip(filter(candidates, request)), expected, candidates)
    })
  )

  it.effect.each<readonly [name: string, candidates: Candidates, request: Request, left: ReadonlyArray<string>]>([
    [
      "those not known to be down",
      gpus({ health: health.Unknown.make({}) }, { health: degraded }, { circuit: "HalfOpen" }, { health: unhealthy }),
      {},
      [gpu0, gpu1, gpu2]
    ],
    ["those with all of the tags", gpus({ tags: [flux] }, { tags: [sdxl, flux] }), { requiredTags: [sdxl] }, [gpu1]],
    ["for a read, those with a full queue too", gpus({ maxQueueDepth: 1, queuePending: 1 }), { kind: "read" }, [gpu0]],
    [
      "those with the memory, and those whose memory isn't known",
      gpus({ vramFree: 8_000 }, { vramFree: 16_000 }, {}),
      { minVramFree: 16_000 },
      [gpu1, gpu2]
    ]
  ])("keeps %s", ([, candidates, request, left]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        Array.map(yield* filter(candidates, request), ({ id }): string => id),
        left
      )
    })
  )
})

describe("ComfyRouter.layerLeastLoaded", () => {
  it.effect.each<readonly [first: string, candidates: Candidates, order: ReadonlyArray<string>]>([
    [
      "a healthy one, then one not asked yet, then one that has trouble, however much each has to do",
      gpus({ health: degraded }, { health: health.Unknown.make({}), queueRunning: 1 }, { queueRunning: 2 }),
      [gpu2, gpu1, gpu0]
    ],
    [
      "the one with the least to do, a call whose prompt is in the queue counted once",
      gpus({ queuePending: 2 }, { queueRunning: 1, inFlight: 1, inFlightQueued: 1 }),
      [gpu1, gpu0]
    ],
    ["one whose circuit is closed", gpus({ circuit: "HalfOpen" }, { queueRunning: 1 }), [gpu1, gpu0]],
    [
      "the one with the least to do for its weight",
      gpus(
        { weight: 1, queueRunning: 1, inFlight: 1 },
        { weight: 2, queuePending: 1, inFlight: 1 },
        { weight: 4, queueRunning: 1, queuePending: 1 }
      ),
      [gpu2, gpu1, gpu0]
    ],
    [
      "of equals the one with the most memory free, then one whose memory isn't known, then one without a GPU",
      gpus({ vramTotal: 0, vramFree: 0 }, {}, { vramTotal: 24_000, vramFree: 12_000 }),
      [gpu2, gpu1, gpu0]
    ],
    ["of two with memory the one with more", gpus({ vramFree: 12_000 }, { vramFree: 48_000 }), [gpu1, gpu0]]
  ])("puts first %s", ([, candidates, order]) =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerLeastLoaded())
      assert.deepStrictEqual<ReadonlyArray<string>>(yield* route(candidates), order)
    })
  )

  it.effect("gives each of those that are equal its turn at random", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerLeastLoaded())
      const firsts = yield* turns(route(gpus({}, {}, {})), 60)
      assert.sameMembers(Array.dedupe(firsts), [gpu0, gpu1, gpu2])
    })
  )

  it.effect("puts first the better of two it draws, and after it the rest in order", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerLeastLoaded({ powerOfTwoChoices: true }))
      const orders = yield* Effect.replicateEffect(
        route(gpus({ queueRunning: 5 }, { queueRunning: 1 }, { queueRunning: 0 })),
        60
      )
      // `gpu-0` loses to whichever is drawn with it.
      assert.sameDeepMembers(
        Array.dedupeWith(orders, (one, other) => Equal.equals(one, other)),
        [
          [gpu2, gpu1, gpu0],
          [gpu1, gpu2, gpu0]
        ]
      )
    })
  )
})

const { a, b, c } = Record.map({ a: "a", b: "b", c: "c" }, (id) => PoolSchema.BackendId.make(id))
/** Backends of these names and weights. */
const weighing = (weights: Readonly<Record<string, number>>) =>
  gpus(...Array.map(Record.toEntries(weights), ([id, weight]) => ({ id: PoolSchema.BackendId.make(id), weight })))
/** The first of each of the orders that a router gives, asked so many times. */
const turns = <E>(route: Effect.Effect<Array.NonEmptyReadonlyArray<PoolSchema.BackendId>, E>, times: number) =>
  Effect.map(Effect.replicateEffect(route, times), (orders) => Array.map(orders, (order) => order[0]))

describe("ComfyRouter.layerRoundRobin", () => {
  it.effect.each<readonly [weights: Readonly<Record<string, number>>, picks: ReadonlyArray<string>]>([
    [{ a: 1, b: 1, c: 1 }, [a, b, c, a, b, c]],
    // NGINX's smooth weighted order: the heaviest one is not picked five times in a row.
    [{ a: 5, b: 1, c: 1 }, [a, a, b, a, c, a, a]],
    [{ a: 1, b: 2 }, [b, a, b, b, a, b]]
  ])("gives backends of weights %o their turns", ([weights, picks]) =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerRoundRobin)
      assert.deepStrictEqual<ReadonlyArray<string>>(yield* turns(route(weighing(weights)), picks.length), picks)
    })
  )

  it.effect("gives the first turn to the healthier of equals", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerRoundRobin)
      assert.deepStrictEqual(yield* route(gpus({ health: degraded }, {})), [gpu1, gpu0])
    })
  )

  it.effect("keeps the turn of a backend that a call leaves out", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerRoundRobin)
      const all = route(weighing({ a: 1, b: 1, c: 1 }))
      assert.deepStrictEqual(yield* turns(all, 2), [a, b])
      // As the pool asks of the one that holds a run's files.
      yield* route(weighing({ b: 1 }))
      assert.deepStrictEqual(yield* turns(all, 1), [c])
    })
  )

  it.effect("takes back the turn of a transaction that fails", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerRoundRobin)
      const all = route(weighing({ a: 1, b: 1 }))
      assert.strictEqual(yield* Effect.flip(Effect.tx(Effect.andThen(all, Effect.fail("given up")))), "given up")
      assert.deepStrictEqual(yield* turns(all, 2), [a, b])
    })
  )
})

describe("ComfyRouter.layerPinned", () => {
  it.effect("gives the backend it was made for, and never another", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerPinned(gpu1))
      assert.deepStrictEqual(yield* route(gpus({}, { queueRunning: 9 })), [gpu1])
      const draining = gpus({}, { health: health.Draining.make({}) })
      assertFailed(yield* Effect.flip(route(draining)), reason.AllDraining.make({}), Array.drop(draining, 1))
      assertFailed(yield* Effect.flip(route(gpus({}))), reason.EmptyPool.make({}), [])
    })
  )
})

describe("ComfyRouter.layerConsistentHash", () => {
  const three = gpus({}, {}, {})
  const [fluxRun, sdxlRun] = [{ workflow: loading("flux-dev.safetensors") }, { workflow: loading("sdxl.safetensors") }]

  it.effect.each<readonly [name: string, options: ComfyRouter.ConsistentHashOptions, one: Request, other: Request]>([
    ["workflows that load the same models", {}, fluxRun, { workflow: loading("flux-dev.safetensors", "99") }],
    ["calls with the same key", {}, { ...fluxRun, affinityKey: "mine" }, { ...sdxlRun, affinityKey: " mine " }],
    [
      "what its own function finds the same",
      { extractKey: () => Option.some("the same") },
      { affinityKey: "mine" },
      { affinityKey: "yours" }
    ],
    [
      "calls with the same key, when its own function finds only spaces",
      { extractKey: () => Option.some("  ") },
      { ...fluxRun, affinityKey: "mine" },
      { ...sdxlRun, affinityKey: "mine" }
    ],
    [
      "workflows that load the same models, when their keys are only spaces",
      {},
      { ...fluxRun, affinityKey: " " },
      fluxRun
    ]
  ])("sends to the same backends %s", ([, options, one, other]) =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerConsistentHash(options))
      const order = yield* route(three, one)
      assert.lengthOf(Array.dedupe(order), 3)
      assert.deepStrictEqual(yield* route(three, other), order)
    })
  )

  it.effect("spreads keys over the backends by their weights, and moves only those that one who joins takes", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerConsistentHash())
      const keys = Array.makeBy(400, (n) => `model-${n}`)
      const placed = (among: Candidates) =>
        Effect.forEach(keys, (affinityKey) => Effect.map(route(among, { affinityKey }), ([first]) => first))
      const all = gpus({ weight: 1 }, { weight: 1 }, { weight: 4 })
      const before = yield* placed(Array.take(all, 2))
      const after = yield* placed(all)
      const share = (id: string) => Array.countBy(after, (each) => each === id) / keys.length
      assert.isAbove(share(gpu2), 0.5)
      assert.isAbove(Math.min(share(gpu0), share(gpu1)), 0.05)
      const moved = Array.filter(Array.zip(before, after), ([one, other]) => one !== other)
      assert.isTrue(Array.every(moved, ([, to]) => to === gpu2))
    })
  )

  it.effect.each<
    readonly [
      name: string,
      options: ComfyRouter.ConsistentHashOptions,
      load: number,
      ofOthers: number,
      isPassedOver: boolean
    ]
  >([
    ["goes on to the next once its backend has more than its share", {}, 3, 0, true],
    ["stays while the others have as much to do", {}, 1, 1, false],
    ["stays while its backend's share is as large as it was told", { maxLoadFactor: 3 }, 3, 0, false],
    ["stays whatever its backend has, when no share was set", { maxLoadFactor: Infinity }, 9, 0, false]
  ])("%s", ([, options, load, ofOthers, isPassedOver]) =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerConsistentHash(options))
      const order = yield* route(three, fluxRun)
      const [first, ...rest] = order
      const loaded = Array.map(three, (each) => ({ ...each, queueRunning: each.id === first ? load : ofOthers }))
      assert.deepStrictEqual<ReadonlyArray<string>>(
        yield* route(loaded, fluxRun),
        isPassedOver ? [...rest, first] : order
      )
    })
  )

  it.effect("counts a backend's share by its part of all the weights, not by its own", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerConsistentHash())
      const two = gpus({ weight: 4 }, { weight: 4 })
      const [first, second] = yield* route(two, fluxRun)
      assert.isDefined(second)
      assert.deepStrictEqual(
        yield* route(
          Array.map(two, (each) => (each.id === first ? { ...each, queueRunning: 2 } : each)),
          fluxRun
        ),
        [second, first]
      )
    })
  )

  it.effect("gives a call without a key to the one with the least to do", () =>
    Effect.gen(function* () {
      const route = yield* routerOf(ComfyRouter.layerConsistentHash({ extractKey: () => Option.none() }))
      assert.deepStrictEqual(yield* route(gpus({ queueRunning: 3 }, {})), [gpu1, gpu0])
    })
  )

  it.effect.each<readonly [option: string, options: ComfyRouter.ConsistentHashOptions]>([
    ["baseWeight", { baseWeight: 0 }],
    ["baseWeight", { baseWeight: 1.5 }],
    ["maxLoadFactor", { maxLoadFactor: 0.5 }],
    ["maxLoadFactor", { maxLoadFactor: Number.NaN }]
  ])("doesn't start with a wrong %s: %o", ([option, options]) =>
    Effect.gen(function* () {
      const defect = yield* defectOf(Layer.build(ComfyRouter.layerConsistentHash(options)))
      assert.instanceOf(defect, ComfyConnection.InvalidOption)
      assert.strictEqual(defect.option, option)
    })
  )
})

/** A pool whose backends have these node classes. */
const backendsWith = (classes: Readonly<Record<string, ReadonlyArray<string>>>) =>
  Layer.unwrap(
    Effect.map(Reactivity.make, (reactivity) =>
      Layer.mock(ComfyBackends.ComfyBackends, {
        reactivity,
        capabilities: Effect.succeed(
          HashMap.fromIterable(
            Array.map(
              Record.toEntries(classes),
              ([id, names]) => [PoolSchema.BackendId.make(id), HashSet.fromIterable(names)] as const
            )
          )
        )
      })
    )
  )

describe("ComfyRouter.layerCapabilityFilter", () => {
  // What `gpu-2` has isn't known.
  const known = { "gpu-0": ["KSampler", "OnlyOn0"], "gpu-1": ["KSampler", "OnlyOn1"] }
  const filterOf = (options?: ComfyRouter.CapabilityFilterOptions) =>
    routerOf(ComfyRouter.layerCapabilityFilter(options).pipe(Layer.provide(backendsWith(known))))

  it.effect.each<
    readonly [
      name: string,
      unknownBehavior: "allow" | "exclude" | undefined,
      request: Request,
      left: ReadonlyArray<string>
    ]
  >([
    ["and those it knows nothing of", undefined, { requiredNodeClasses: ["OnlyOn1"] }, [gpu1, gpu2]],
    ["alone, when told so", "exclude", { requiredNodeClasses: ["OnlyOn1"] }, [gpu1]],
    [
      "alone, by the nodes of its workflow",
      "exclude",
      { workflow: { "1": { class_type: "KSampler", inputs: {} }, "2": { class_type: "OnlyOn0", inputs: {} } } },
      [gpu0]
    ],
    ["and all others, for a call that needs none", "exclude", {}, [gpu0, gpu1, gpu2]]
  ])("lets those take a call that have its node classes, %s", ([, unknownBehavior, request, left]) =>
    Effect.gen(function* () {
      const route = yield* filterOf({ unknownBehavior })
      assert.sameMembers<string>([...(yield* route(gpus({}, {}, {}), request))], [...left])
    })
  )

  it.effect.each<readonly [name: string, needed: ReadonlyArray<string>, missing: ReadonlyArray<string>]>([
    ["that none of them has", ["KSampler", "OnlyOn0", "OnNone"], ["OnNone"]],
    ["that no one of them has all of", ["KSampler", "OnlyOn0", "OnlyOn1"], ["OnlyOn0", "OnlyOn1"]]
  ])("names the node classes %s", ([, requiredNodeClasses, missingNodeClasses]) =>
    Effect.gen(function* () {
      const route = yield* filterOf()
      const candidates = gpus({}, {})
      const error = yield* Effect.flip(route(candidates, { requiredNodeClasses }))
      assertFailed(error, reason.NoMatchingCapabilities.make({ missingNodeClasses }), candidates)
    })
  )

  it.effect("ranks those with the router it is given", () =>
    Effect.gen(function* () {
      const route = yield* filterOf({ base: ComfyRouter.layerRoundRobin })
      const all = route(gpus({}, {}), { requiredNodeClasses: ["KSampler"] })
      assert.deepStrictEqual(yield* turns(all, 3), [gpu0, gpu1, gpu0])
    })
  )
})

/**
 * Pluggable routing strategies for `MultiHost`.
 *
 * `ComfyRouter` ranks eligible backends in preference order — the first entry
 * is the primary target and the rest are failover candidates for
 * `ExecutionPlan`. Configure strategy by providing a `Layer` (such as
 * `layerLeastLoaded`, `layerRoundRobin`, `layerConsistentHash`,
 * `layerCapabilityFilter`, or `layerPinned`), never by string flags in the
 * library API.
 *
 * When no `ComfyRouter` layer is provided, `MultiHost` defaults to
 * `layerLeastLoaded()`.
 *
 * @since 0.0.3
 */
import {
  Array,
  Boolean as EffectBoolean,
  Context,
  Effect,
  Formatter,
  Hash,
  HashMap,
  HashRing,
  HashSet,
  Layer,
  Number as EffectNumber,
  Option,
  Order,
  PrimaryKey,
  Random,
  String,
  TxRef
} from "effect"
import * as ComfyConnection from "../ComfyConnection.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { ComfyBackends } from "./ComfyBackends.ts"
import { NoAvailableBackend, NoBackendReason } from "./PoolError.ts"
import type { BackendId, BackendSnapshot } from "./PoolSchema.ts"
import { extractNodeClasses, extractWorkflowAffinity } from "./internal/affinity.ts"
import { effectiveLoad, filterEligibleSnapshots, healthRank, isWithoutGpu } from "./internal/eligibility.ts"
import { PoolAffinity } from "./PoolAffinity.ts"

/**
 * Context for one pooled routing decision.
 *
 * @since 0.0.3
 * @category models
 */
export interface RoutingRequest {
  /** Procedure tag being dispatched (e.g. `"Run"`, `"GetObjectInfo"`). */
  readonly procedure: string
  /** Whether this procedure mutates/owns state or is an idempotent read. */
  readonly kind: "write" | "read"
  /** Optional workflow being executed or inspected. */
  readonly workflow?: ApiWorkflow | undefined
  /** Required node class types, when extracted from a workflow. */
  readonly requiredNodeClasses?: ReadonlyArray<string> | undefined
  /**
   * The key from `x-comfy-affinity`, or the one the pool works out for a
   * `RunTemplate` from the models its template loads (`PoolAffinity`).
   */
  readonly affinityKey?: string | undefined
  /** Required capability tags (every listed tag must be present on the backend). */
  readonly requiredTags?: ReadonlyArray<string> | undefined
  /**
   * Optional minimum free VRAM in bytes. A backend whose VRAM is not known yet
   * stays eligible; one without a GPU has none, so it does not.
   */
  readonly minVramFree?: number | undefined
}

/**
 * Options for `ComfyRouter.layerLeastLoaded`.
 *
 * @since 0.0.3
 * @category models
 */
export interface LeastLoadedOptions {
  /**
   * When `true`, samples two random eligible backends and prefers the less
   * loaded of the pair (Power of Two Choices), falling back through the rest
   * of the eligible pool in load order. Helpful on large fleets.
   *
   * Default: `false`.
   */
  readonly powerOfTwoChoices?: boolean | undefined
}

/**
 * Options for `ComfyRouter.layerConsistentHash`.
 *
 * @since 0.0.3
 * @category models
 */
export interface ConsistentHashOptions {
  /** Virtual points per unit weight on the `HashRing`. Must be a positive integer. Default: `128`. */
  readonly baseWeight?: number | undefined
  /**
   * Bounded-loads spillover factor: if the primary ring candidate's load
   * reaches `ceil(maxLoadFactor * (totalLoad + 1) * weight / totalWeight)`,
   * the request spills over to the next ring candidate with headroom.
   * Must be `>= 1` or `Infinity`. Default: `1.25`. Set to `Infinity` to
   * disable load spillover.
   */
  readonly maxLoadFactor?: number | undefined
  /**
   * Custom affinity key extractor, asked first. Defaults to
   * `request.affinityKey`, falling back to the key `PoolAffinity.workflowKey`
   * makes of `request.workflow`. A `RunTemplate`'s request has no `workflow`:
   * its `affinityKey` is the key its model loaders make, as the default gives
   * `Run`.
   */
  readonly extractKey?: (request: RoutingRequest) => Option.Option<string>
}

/**
 * Options for `ComfyRouter.layerCapabilityFilter`.
 *
 * @since 0.0.3
 * @category models
 */
export interface CapabilityFilterOptions<E = never, R = never> {
  /**
   * Inner routing layer used to rank the capability-compatible backends.
   * Defaults to `layerLeastLoaded()`.
   */
  readonly base?: Layer.Layer<ComfyRouter, E, R> | undefined
  /**
   * Whether a backend whose `/object_info` capabilities have not yet been
   * observed stays eligible (`"allow"`, default) or is excluded until probed
   * (`"exclude"`).
   */
  readonly unknownBehavior?: "allow" | "exclude" | undefined
}

/**
 * Service ranking eligible ComfyUI backends in preference order for a pooled
 * request.
 *
 * @since 0.0.3
 * @category services
 */
export class ComfyRouter extends Context.Service<
  ComfyRouter,
  {
    /**
     * Ranks eligible backends from `candidates` in preference order (first is
     * the primary choice, the rest are failover candidates for
     * `ExecutionPlan`).
     */
    readonly route: (
      request: RoutingRequest,
      candidates: ReadonlyArray<BackendSnapshot>
    ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
    /**
     * Whether `route` ranks by `request.affinityKey`. When it does, a pooled
     * `RunTemplate` that carries no `x-comfy-affinity` first describes its
     * template on one backend, to give the key its model loaders make, as
     * `Run` gets from its workflow, unless the pool already placed its prompt
     * id. Default: `false`, so a router that ignores the key costs no extra
     * call.
     */
    readonly usesAffinity?: boolean | undefined
  }
>()("effect-comfy/pool/ComfyRouter") {}

/**
 * Filters `candidates` down to backends eligible to serve `request`:
 * non-draining, healthy/unknown/degraded (and circuit not `Open`), carrying all
 * `requiredTags`, below `maxQueueDepth` (for writes), and meeting `minVramFree`
 * (when free VRAM is known, as it is to be 0 for a backend without a GPU).
 *
 * Fails with a self-describing `NoAvailableBackend` explaining why no backend
 * qualified.
 *
 * **Example** (Filtering healthy candidates with tag requirements)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyConnection } from "effect-comfy"
 * import { ComfyRouter, PoolSchema } from "effect-comfy/pool"
 *
 * const candidates: ReadonlyArray<PoolSchema.BackendSnapshot> = [
 *   {
 *     id: PoolSchema.BackendId.make("gpu-0"),
 *     health: PoolSchema.BackendHealth.cases.Healthy.make({}),
 *     connection: ComfyConnection.ConnectionState.cases.Connected.make({}),
 *     weight: 1,
 *     tags: [PoolSchema.BackendTag.make("flux")],
 *     queueRunning: 0,
 *     queuePending: 0,
 *     inFlight: 0
 *   }
 * ]
 *
 * const eligible = Effect.runSync(
 *   ComfyRouter.filterEligible({ procedure: "Run", kind: "write", requiredTags: ["flux"] }, candidates)
 * )
 * eligible.map((b) => b.id) // => ["gpu-0"]
 * ```
 *
 * @since 0.0.3
 * @category filtering
 */
export const filterEligible = (
  request: RoutingRequest,
  candidates: ReadonlyArray<BackendSnapshot>
): Effect.Effect<Array.NonEmptyReadonlyArray<BackendSnapshot>, NoAvailableBackend> =>
  filterEligibleSnapshots(candidates, {
    kind: request.kind,
    requiredTags: request.requiredTags,
    minVramFree: request.minVramFree
  })

interface ScoredCandidate {
  readonly snapshot: BackendSnapshot
  readonly rank: number
  readonly load: number
  readonly tieBreak: number
}

// Strict total order: health rank -> effective load -> a GPU, or one not ruled out yet -> higher known VRAM (unknown
// after known) -> random tieBreak -> id.
const byScoredOrder: Order.Order<ScoredCandidate> = Order.combineAll([
  Order.mapInput(EffectNumber.Order, (candidate: ScoredCandidate) => candidate.rank),
  Order.mapInput(EffectNumber.Order, (candidate: ScoredCandidate) => candidate.load),
  Order.mapInput(EffectBoolean.Order, (candidate: ScoredCandidate) => isWithoutGpu(candidate.snapshot)),
  Order.mapInput(Order.flip(Option.makeOrder(EffectNumber.Order)), (candidate: ScoredCandidate) =>
    Option.fromUndefinedOr(candidate.snapshot.vramFree)
  ),
  Order.mapInput(EffectNumber.Order, (candidate: ScoredCandidate) => candidate.tieBreak),
  Order.mapInput(String.Order, (candidate: ScoredCandidate) => candidate.snapshot.id)
])

interface WeightedCandidate {
  readonly snapshot: BackendSnapshot
  readonly effectiveWeight: number
}

const byWeightDesc: Order.Order<WeightedCandidate> = Order.combineAll([
  Order.mapInput(Order.flip(EffectNumber.Order), (candidate: WeightedCandidate) => candidate.effectiveWeight),
  Order.mapInput(EffectNumber.Order, (candidate: WeightedCandidate) => healthRank(candidate.snapshot)),
  Order.mapInput(String.Order, (candidate: WeightedCandidate) => candidate.snapshot.id)
])

const rankLeastLoaded = (
  eligible: Array.NonEmptyReadonlyArray<BackendSnapshot>,
  powerOfTwoChoices: boolean
): Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>> =>
  Effect.gen(function* () {
    const scored = yield* Effect.forEach(eligible, (snapshot) =>
      Effect.map(Random.next, (tieBreak): ScoredCandidate => ({
        snapshot,
        rank: healthRank(snapshot),
        load: effectiveLoad(snapshot),
        tieBreak
      }))
    )
    const sorted = Array.sort(scored, byScoredOrder)
    const rankedIds = Array.map(sorted, (item) => item.snapshot.id)
    if (!Array.isReadonlyArrayNonEmpty(rankedIds)) {
      return [eligible[0].id]
    }
    if (!powerOfTwoChoices || eligible.length <= 2) {
      return rankedIds
    }
    // Sample two distinct eligible backends and promote ONLY the winner to first,
    // leaving the remaining failover order strictly sorted by load.
    const i = yield* Random.nextIntBetween(0, scored.length, { halfOpen: true })
    const offset = yield* Random.nextIntBetween(1, scored.length, { halfOpen: true })
    const j = (i + offset) % scored.length
    const firstOpt = Array.get(scored, i)
    const secondOpt = Array.get(scored, j)
    if (Option.isNone(firstOpt) || Option.isNone(secondOpt)) {
      return rankedIds
    }
    const winner =
      byScoredOrder(firstOpt.value, secondOpt.value) <= 0 ? firstOpt.value.snapshot.id : secondOpt.value.snapshot.id
    const rest = Array.filter(rankedIds, (id) => id !== winner)
    return [winner, ...rest]
  })

/**
 * Least-loaded routing strategy (default for `MultiHost`).
 *
 * Ranks eligible backends by:
 * 1. Health preference (`Healthy` > `Unknown` > `Degraded` / `HalfOpen`)
 * 2. Effective weighted load `(queueRunning + queuePending + inFlight) / weight`
 * 3. Higher known `vramFree` (known VRAM before unknown, and a backend without
 *    a GPU after both)
 * 4. Random tie-breaking via Effect's `Random` service
 *
 * Pass `{ powerOfTwoChoices: true }` to sample two random eligible backends on
 * pools larger than 2 and prefer the less loaded of the pair.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerLeastLoaded = (options?: LeastLoadedOptions): Layer.Layer<ComfyRouter> => {
  const p2c = options?.powerOfTwoChoices ?? false
  return Layer.succeed(
    ComfyRouter,
    ComfyRouter.of({
      route: (request, candidates) =>
        Effect.flatMap(filterEligible(request, candidates), (eligible) => rankLeastLoaded(eligible, p2c))
    })
  )
}

/**
 * Smooth weighted round-robin strategy (NGINX algorithm) over eligible
 * backends. A backend a call leaves out (draining, refused by tags, filtered
 * by `layerCapabilityFilter`) keeps its place in the rotation until it is
 * offered again. The rotation holds one number for every backend id it has
 * seen.
 *
 * Uses `TxRef` so weight adjustments compose atomically inside `Effect.tx` and
 * automatically roll back on transaction retry.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRoundRobin: Layer.Layer<ComfyRouter> = Layer.effect(
  ComfyRouter,
  Effect.map(TxRef.make(HashMap.empty<BackendId, number>()), (weightsRef) =>
    ComfyRouter.of({
      route: (request, candidates) =>
        Effect.flatMap(filterEligible(request, candidates), (eligible) =>
          Effect.tx(
            Effect.gen(function* () {
              const current = yield* TxRef.get(weightsRef)
              let totalWeight = 0
              const updated: Array<WeightedCandidate> = []
              for (const snapshot of eligible) {
                totalWeight += snapshot.weight
                const prev = Option.getOrElse(HashMap.get(current, snapshot.id), () => 0)
                updated.push({ snapshot, effectiveWeight: prev + snapshot.weight })
              }

              const ordered = Array.sort(updated, byWeightDesc)
              if (!Array.isReadonlyArrayNonEmpty(ordered)) {
                return [eligible[0].id]
              }
              const winner = ordered[0]
              // A backend left out of this call (not eligible now, or not
              // offered, as when the pool asks about the one backend holding
              // a write's files) keeps its weight, as NGINX keeps a down
              // peer's, so a call that offers a few backends resets no other.
              let nextMap = current
              for (const entry of ordered) {
                const nextWeight =
                  entry.snapshot.id === winner.snapshot.id ? entry.effectiveWeight - totalWeight : entry.effectiveWeight
                nextMap = HashMap.set(nextMap, entry.snapshot.id, nextWeight)
              }
              yield* TxRef.set(weightsRef, nextMap)
              return Array.map(ordered, (entry) => entry.snapshot.id)
            })
          )
        )
    })
  )
)

/**
 * Always routes to `backendId` if it is present and eligible in `candidates`,
 * failing with `NoAvailableBackend` otherwise.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerPinned = (backendId: BackendId): Layer.Layer<ComfyRouter> =>
  Layer.succeed(
    ComfyRouter,
    ComfyRouter.of({
      route: (request, candidates) => {
        const match = Array.findFirst(candidates, (item) => item.id === backendId)
        if (Option.isNone(match)) {
          return Effect.fail(new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) }))
        }
        return Effect.map(filterEligible(request, [match.value]), () => [backendId] as const)
      }
    })
  )

interface RingNode extends PrimaryKey.PrimaryKey {
  readonly id: BackendId
}

const makeRingNode = (id: BackendId): RingNode => ({
  id,
  [PrimaryKey.symbol]() {
    return id
  }
})

interface CachedRing {
  readonly signature: string
  readonly ring: HashRing.HashRing<RingNode>
}

const bySnapshotId: Order.Order<BackendSnapshot> = Order.mapInput(String.Order, (snapshot) => snapshot.id)

const ringSignature = (candidates: ReadonlyArray<BackendSnapshot>): string =>
  Array.join(
    Array.map(Array.sort(candidates, bySnapshotId), (snapshot) => `${snapshot.id}\0${snapshot.weight}`),
    "\n"
  )

const buildHashRing = (candidates: ReadonlyArray<BackendSnapshot>, baseWeight: number): HashRing.HashRing<RingNode> => {
  const ring = HashRing.make<RingNode>({ baseWeight })
  for (const snapshot of Array.sort(candidates, bySnapshotId)) {
    HashRing.add(ring, makeRingNode(snapshot.id), { weight: snapshot.weight })
  }
  return ring
}

const findStartIndex = (points: ReadonlyArray<readonly [number, string]>, hash: number): number => {
  const len = points.length
  let lo = 0
  let hi = len - 1
  while (lo <= hi) {
    const mid = ((lo + hi) / 2) >>> 0
    const entry = Array.get(points, mid)
    if (Option.isSome(entry) && entry.value[0] >= hash) {
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  const a = lo === len ? len - 1 : lo
  const b = lo - 1
  if (b < 0) {
    return a
  }
  const entryA = Array.get(points, a)
  const entryB = Array.get(points, b)
  if (Option.isNone(entryA) || Option.isNone(entryB)) {
    return a
  }
  return Math.abs(entryA.value[0] - hash) <= Math.abs(entryB.value[0] - hash) ? a : b
}

const rawLoad = (snapshot: BackendSnapshot): number => snapshot.queueRunning + snapshot.queuePending + snapshot.inFlight

const normalizeAffinityKey = (key: string): Option.Option<string> => {
  const trimmed = String.trim(key)
  return String.isEmpty(trimmed) ? Option.none() : Option.some(trimmed)
}

// The workflow's own key is made by the `PoolAffinity` of the call, the one
// the pool makes a template's key by.
const resolveAffinityKey = (
  request: RoutingRequest,
  extractKey?: (request: RoutingRequest) => Option.Option<string>
): Effect.Effect<Option.Option<string>> => {
  if (extractKey !== undefined) {
    const custom = Option.flatMap(extractKey(request), (key) => normalizeAffinityKey(key))
    if (Option.isSome(custom)) {
      return Effect.succeed(custom)
    }
  }
  if (request.affinityKey !== undefined) {
    const explicit = normalizeAffinityKey(request.affinityKey)
    if (Option.isSome(explicit)) {
      return Effect.succeed(explicit)
    }
  }
  const workflow = request.workflow
  return workflow === undefined
    ? Effect.succeedNone
    : Effect.map(Effect.service(PoolAffinity), (config) => extractWorkflowAffinity(config, workflow))
}

const rankConsistentHash = (
  ring: HashRing.HashRing<RingNode>,
  eligible: Array.NonEmptyReadonlyArray<BackendSnapshot>,
  key: string,
  maxLoadFactor: number
): Array.NonEmptyReadonlyArray<BackendId> => {
  const eligibleById = HashMap.fromIterable(Array.map(eligible, (snap) => [snap.id as string, snap] as const))
  const points = ring.ring
  const len = points.length
  const ordered: Array<BackendSnapshot> = []
  if (len > 0) {
    let seen = HashSet.empty<BackendId>()
    const start = findStartIndex(points, Hash.string(key))
    for (let offset = 0; offset < len && ordered.length < eligible.length; offset++) {
      const point = Array.get(points, (start + offset) % len)
      if (Option.isNone(point)) {
        continue
      }
      const snap = HashMap.get(eligibleById, point.value[1])
      if (Option.isSome(snap) && !HashSet.has(seen, snap.value.id)) {
        seen = HashSet.add(seen, snap.value.id)
        ordered.push(snap.value)
      }
    }
  }

  if (!Array.isReadonlyArrayNonEmpty(ordered)) {
    return [eligible[0].id]
  }

  if (!globalThis.Number.isFinite(maxLoadFactor) || ordered.length <= 1) {
    return Array.map(ordered, (item) => item.id)
  }

  // Consistent hashing with bounded loads: spill over when a candidate's load
  // reaches ceil(maxLoadFactor * (totalLoad + 1) * weight / totalWeight).
  let totalLoad = 0
  let totalWeight = 0
  for (const snapshot of ordered) {
    totalLoad += rawLoad(snapshot)
    totalWeight += snapshot.weight
  }
  const underCap: Array<BackendId> = []
  const overCap: Array<BackendId> = []
  for (const snapshot of ordered) {
    const limit = Math.max(1, Math.ceil((maxLoadFactor * (totalLoad + 1) * snapshot.weight) / totalWeight))
    if (rawLoad(snapshot) < limit) {
      underCap.push(snapshot.id)
    } else {
      overCap.push(snapshot.id)
    }
  }
  const combined = [...underCap, ...overCap]
  return Array.isReadonlyArrayNonEmpty(combined) ? combined : [ordered[0].id]
}

const invalidRouterOption = (option: string, input: unknown, expected: string) =>
  Effect.die(new ComfyConnection.InvalidOption({ option, value: Formatter.format(input), expected }))

/**
 * Consistent-hashing router with bounded loads (`effect/HashRing` +
 * `effect/PrimaryKey`) for VRAM checkpoint/model locality.
 *
 * Caches the `HashRing` across requests as long as pool membership and weights
 * stay unchanged, walking virtual points clockwise without mutating or
 * rebuilding the ring per request. Routes workflows loading the same heavy
 * models (by default the diffusion model and text encoders, whatever LoRA or
 * VAE they add: see `PoolAffinity`), or carrying the same `x-comfy-affinity`
 * header, to the same warm GPU while automatically spilling over to the next
 * ring neighbor when that GPU's load exceeds `maxLoadFactor`. Requests with no
 * affinity key fall back to least-loaded ranking.
 *
 * Dies with `ComfyConnection.InvalidOption` when `baseWeight` is not a
 * positive integer or `maxLoadFactor` is neither `Infinity` nor a finite
 * number `>= 1`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerConsistentHash = (options?: ConsistentHashOptions): Layer.Layer<ComfyRouter> =>
  Layer.effect(
    ComfyRouter,
    Effect.gen(function* () {
      const baseWeight = options?.baseWeight ?? 128
      if (!globalThis.Number.isInteger(baseWeight) || baseWeight <= 0) {
        return yield* invalidRouterOption("baseWeight", baseWeight, "a positive integer")
      }
      const maxLoadFactor = options?.maxLoadFactor ?? 1.25
      if (
        maxLoadFactor !== globalThis.Number.POSITIVE_INFINITY &&
        (!globalThis.Number.isFinite(maxLoadFactor) || maxLoadFactor < 1)
      ) {
        return yield* invalidRouterOption("maxLoadFactor", maxLoadFactor, "a finite number >= 1 or Infinity")
      }
      const extractKey = options?.extractKey
      const cacheRef = yield* TxRef.make<Option.Option<CachedRing>>(Option.none())

      const getOrBuildRing = (candidates: ReadonlyArray<BackendSnapshot>): Effect.Effect<HashRing.HashRing<RingNode>> =>
        Effect.tx(
          Effect.gen(function* () {
            const sig = ringSignature(candidates)
            const cached = yield* TxRef.get(cacheRef)
            if (Option.isSome(cached) && cached.value.signature === sig) {
              return cached.value.ring
            }
            const ring = buildHashRing(candidates, baseWeight)
            yield* TxRef.set(cacheRef, Option.some({ signature: sig, ring }))
            return ring
          })
        )

      return ComfyRouter.of({
        usesAffinity: true,
        route: (request, candidates) =>
          Effect.gen(function* () {
            const eligible = yield* filterEligible(request, candidates)
            const key = yield* resolveAffinityKey(request, extractKey)
            if (Option.isNone(key)) {
              return yield* rankLeastLoaded(eligible, false)
            }
            const ring = yield* getOrBuildRing(candidates)
            return rankConsistentHash(ring, eligible, key.value, maxLoadFactor)
          })
      })
    })
  )

/**
 * Higher-order router layer that filters candidate backends by their cached
 * ComfyUI `/object_info` node classes (`ComfyBackends.capabilities`) before
 * delegating ranking to `options.base` (default: `layerLeastLoaded()`).
 *
 * Fails with `NoAvailableBackend(NoMatchingCapabilities({ missingNodeClasses }))`
 * when no eligible backend supports every `class_type` required by the request.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerCapabilityFilter = <E = never, R = never>(
  options?: CapabilityFilterOptions<E, R>
): Layer.Layer<ComfyRouter, E, ComfyBackends | R> => {
  const baseLayer: Layer.Layer<ComfyRouter, E, R> = options?.base ?? layerLeastLoaded()
  const unknownBehavior = options?.unknownBehavior ?? "allow"
  return Layer.effect(
    ComfyRouter,
    Effect.gen(function* () {
      const backends = yield* ComfyBackends
      const inner = yield* ComfyRouter
      return ComfyRouter.of({
        usesAffinity: inner.usesAffinity,
        route: (request, candidates) =>
          Effect.gen(function* () {
            const required =
              request.requiredNodeClasses ??
              (request.workflow === undefined ? [] : extractNodeClasses(request.workflow))
            if (!Array.isReadonlyArrayNonEmpty(required)) {
              return yield* inner.route(request, candidates)
            }
            const eligible = yield* filterEligible(request, candidates)
            const capsMap = yield* backends.capabilities
            const compatible = Array.filter(eligible, (snapshot) =>
              Option.match(HashMap.get(capsMap, snapshot.id), {
                onNone: () => unknownBehavior === "allow",
                onSome: (supported) => Array.every(required, (cls) => HashSet.has(supported, cls))
              })
            )
            if (Array.isReadonlyArrayNonEmpty(compatible)) {
              return yield* inner.route(request, compatible)
            }
            // Prefer reporting classes absent on every known backend; if
            // capabilities are split across backends, report only the classes
            // missing on at least one known backend (never blaming universally
            // supported nodes like KSampler).
            const knownCaps = Array.getSomes(Array.map(eligible, (snapshot) => HashMap.get(capsMap, snapshot.id)))
            const missingEverywhere = Array.filter(required, (cls) =>
              Array.every(knownCaps, (supported) => !HashSet.has(supported, cls))
            )
            const missingOnSome = Array.filter(required, (cls) =>
              Array.some(knownCaps, (supported) => !HashSet.has(supported, cls))
            )
            const reported = Array.isReadonlyArrayNonEmpty(missingEverywhere)
              ? missingEverywhere
              : Array.isReadonlyArrayNonEmpty(missingOnSome)
                ? missingOnSome
                : required
            return yield* new NoAvailableBackend({
              reason: NoBackendReason.cases.NoMatchingCapabilities.make({ missingNodeClasses: reported })
            })
          })
      })
    })
  ).pipe(Layer.provide(baseLayer))
}

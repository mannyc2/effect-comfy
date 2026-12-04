/**
 * Pluggable routing strategies for `MultiHost`.
 *
 * `ComfyRouter` ranks eligible backends in preference order — the first entry
 * is the primary target and the rest are failover candidates for
 * `ExecutionPlan`. Configure strategy by providing a `Layer` (such as
 * `layerLeastLoaded`, `layerRoundRobin`, or `layerPinned`), never by string
 * flags in the library API.
 *
 * When no `ComfyRouter` layer is provided, `MultiHost` defaults to
 * `layerLeastLoaded()`.
 *
 * @since 0.0.3
 */
import {
  Array,
  Context,
  Effect,
  HashMap,
  Layer,
  Number as EffectNumber,
  Option,
  Order,
  Random,
  String,
  TxRef
} from "effect"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { NoAvailableBackend, NoBackendReason } from "./HostError.ts"
import type { BackendId, BackendSnapshot } from "./HostSchema.ts"
import { effectiveLoad, filterEligibleSnapshots, healthRank } from "./internal/eligibility.ts"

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
  /** Optional affinity key from `x-comfy-affinity` or workflow model loaders. */
  readonly affinityKey?: string | undefined
  /** Required capability tags (every listed tag must be present on the backend). */
  readonly requiredTags?: ReadonlyArray<string> | undefined
  /** Optional minimum free VRAM in bytes (backends with unknown VRAM stay eligible). */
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
  }
>()("effect-comfy/host/ComfyRouter") {}

/**
 * Filters `candidates` down to backends eligible to serve `request`:
 * non-draining, healthy/unknown/degraded (and circuit not `Open`), carrying all
 * `requiredTags`, below `maxQueueDepth` (for writes), and meeting `minVramFree`
 * (when free VRAM is known).
 *
 * Fails with a self-describing `NoAvailableBackend` explaining why no backend
 * qualified.
 *
 * **Example** (Filtering healthy candidates with tag requirements)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyConnection } from "effect-comfy"
 * import { ComfyRouter, HostSchema } from "effect-comfy/host"
 *
 * const candidates: ReadonlyArray<HostSchema.BackendSnapshot> = [
 *   {
 *     id: HostSchema.BackendId.make("gpu-0"),
 *     health: HostSchema.BackendHealth.cases.Healthy.make({}),
 *     connection: ComfyConnection.ConnectionState.cases.Connected.make({}),
 *     weight: 1,
 *     tags: [HostSchema.BackendTag.make("flux")],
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

// Strict total order: health rank -> effective load -> higher known VRAM (unknown after known) -> random tieBreak -> id.
const byScoredOrder: Order.Order<ScoredCandidate> = Order.combineAll([
  Order.mapInput(EffectNumber.Order, (candidate: ScoredCandidate) => candidate.rank),
  Order.mapInput(EffectNumber.Order, (candidate: ScoredCandidate) => candidate.load),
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
 * 3. Higher known `vramFree` (known VRAM before unknown)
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
 * backends.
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
              // Drop absent/deregistered backends so active weights stay balanced and bounded.
              let nextMap = HashMap.empty<BackendId, number>()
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

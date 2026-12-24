/**
 * Shared backend eligibility and scoring predicates used by `ComfyBackends`
 * and `ComfyRouter`.
 */
import { Array, Effect, Option } from "effect"
import { NoAvailableBackend, NoBackendReason } from "../PoolError.ts"
import { BackendHealth, type BackendSnapshot, type BackendTag } from "../PoolSchema.ts"

interface EligibilityFilter {
  readonly kind: "read" | "write"
  readonly requiredTags?: ReadonlyArray<string> | undefined
  readonly minVramFree?: number | undefined
}

const hasAllTags = (backendTags: ReadonlyArray<BackendTag>, required: ReadonlyArray<string>): boolean =>
  Array.every(required, (tag) => Array.some(backendTags, (present) => present === tag))

/** Numeric preference rank for a backend's current health & circuit state (lower is healthier). */
export const healthRank = (snapshot: BackendSnapshot): number => {
  if (snapshot.circuit === "Open") {
    return 4
  }
  const base = BackendHealth.match(snapshot.health, {
    Healthy: () => 0,
    Unknown: () => 1,
    Degraded: () => 2,
    Draining: () => 3,
    Unhealthy: () => 4
  })
  return snapshot.circuit === "HalfOpen" ? Math.max(base, 2) : base
}

/** Weight-normalized effective load `(queueRunning + queuePending + inFlight) / weight`. */
export const effectiveLoad = (snapshot: BackendSnapshot): number =>
  (snapshot.queueRunning + snapshot.queuePending + snapshot.inFlight) / snapshot.weight

/**
 * True when a backend is known to have no GPU: a probe gives it 0 bytes of
 * VRAM, where one not probed yet has no `vramTotal`.
 */
export const isWithoutGpu = (snapshot: BackendSnapshot): boolean => snapshot.vramTotal === 0

const isExcludedHealth = (snapshot: BackendSnapshot): boolean =>
  BackendHealth.guards.Unhealthy(snapshot.health) || snapshot.circuit === "Open"

/** True when a backend is eligible to receive pooled work (not draining, unhealthy, or circuit-open). */
export const isReadyBackend = (snapshot: BackendSnapshot): boolean =>
  !BackendHealth.guards.Draining(snapshot.health) && !isExcludedHealth(snapshot)

const hasCapacity = (snapshot: BackendSnapshot): boolean =>
  snapshot.maxQueueDepth === undefined ||
  snapshot.queueRunning + snapshot.queuePending + snapshot.inFlight < snapshot.maxQueueDepth

/**
 * Filters `candidates` down to backends eligible for `filter`, returning a
 * self-describing `NoAvailableBackend` when none qualify.
 *
 * Pure reads (`kind === "read"`) skip the `maxQueueDepth` admission cap so
 * reads (`GetObjectInfo`, `GetImage`, `DescribeTemplate`, shared `GetWorkflow`)
 * keep working while prompt queues are full.
 */
export const filterEligibleSnapshots = (
  candidates: ReadonlyArray<BackendSnapshot>,
  filter: EligibilityFilter
): Effect.Effect<Array.NonEmptyReadonlyArray<BackendSnapshot>, NoAvailableBackend> => {
  if (!Array.isReadonlyArrayNonEmpty(candidates)) {
    return Effect.fail(new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) }))
  }
  const nonDraining = Array.filter(candidates, (item) => !BackendHealth.guards.Draining(item.health))
  if (!Array.isReadonlyArrayNonEmpty(nonDraining)) {
    return Effect.fail(new NoAvailableBackend({ reason: NoBackendReason.cases.AllDraining.make({}) }))
  }
  const available = Array.filter(nonDraining, (item) => !isExcludedHealth(item))
  if (!Array.isReadonlyArrayNonEmpty(available)) {
    return Effect.fail(new NoAvailableBackend({ reason: NoBackendReason.cases.AllUnhealthy.make({}) }))
  }
  const requiredTags = filter.requiredTags ?? []
  const tagged = Array.isReadonlyArrayNonEmpty(requiredTags)
    ? Array.filter(available, (item) => hasAllTags(item.tags, requiredTags))
    : available
  if (!Array.isReadonlyArrayNonEmpty(tagged)) {
    return Effect.fail(
      new NoAvailableBackend({
        reason: NoBackendReason.cases.NoMatchingTags.make({ requiredTags })
      })
    )
  }
  const withCapacity = filter.kind === "read" ? tagged : Array.filter(tagged, (item) => hasCapacity(item))
  if (!Array.isReadonlyArrayNonEmpty(withCapacity)) {
    const cap = Option.getOrUndefined(Array.findFirst(tagged, (item) => Option.fromUndefinedOr(item.maxQueueDepth)))
    return Effect.fail(
      new NoAvailableBackend({
        reason: NoBackendReason.cases.AllBusy.make(cap === undefined ? {} : { maxQueueDepth: cap })
      })
    )
  }
  const minVram = filter.minVramFree
  if (minVram !== undefined) {
    const withVram = Array.filter(withCapacity, (item) => item.vramFree === undefined || item.vramFree >= minVram)
    if (!Array.isReadonlyArrayNonEmpty(withVram)) {
      return Effect.fail(new NoAvailableBackend({ reason: NoBackendReason.cases.AllBusy.make({}) }))
    }
    return Effect.succeed(withVram)
  }
  return Effect.succeed(withCapacity)
}

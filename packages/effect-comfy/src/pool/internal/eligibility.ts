/**
 * Shared backend eligibility and scoring predicates used by `ComfyBackends`
 * and `ComfyRouter`.
 */
import { Array, Result } from "effect"
import { NoAvailableBackend, NoBackendReason } from "../PoolError.ts"
import { BackendHealth, type BackendSnapshot, type BackendTag } from "../PoolSchema.ts"

interface EligibilityFilter {
  readonly kind: "read" | "write"
  readonly requiredTags?: ReadonlyArray<string> | undefined
  readonly minVramFree?: number | undefined
}

/** Whether a backend has every tag that a call asks for. */
export const hasAllTags = (backendTags: ReadonlyArray<BackendTag>, required: ReadonlyArray<string>): boolean =>
  Array.every(required, (tag) => Array.some(backendTags, (present) => present === tag))

/** How much a call prefers others to an eligible backend, by its health and circuit: the lower, the healthier. */
export const healthRank = (snapshot: BackendSnapshot): number => {
  const base = BackendHealth.match(snapshot.health, {
    Healthy: () => 0,
    Unknown: () => 1,
    Degraded: () => 2,
    Draining: () => 3,
    Unhealthy: () => 4
  })
  return snapshot.circuit === "HalfOpen" ? Math.max(base, 2) : base
}

/**
 * What a backend has to do: the prompts in ComfyUI's queue, and the pooled
 * calls whose prompt is not in it yet.
 */
export const loadOf = ({ inFlight, inFlightQueued = 0, queuePending, queueRunning }: BackendSnapshot): number =>
  queueRunning + queuePending + inFlight - inFlightQueued

/** `loadOf` a backend, by its weight. */
export const effectiveLoad = (snapshot: BackendSnapshot): number => loadOf(snapshot) / snapshot.weight

/**
 * True when a backend is known to have no GPU: a probe gives it 0 bytes of
 * VRAM, where one not probed yet has no `vramTotal`.
 */
export const isWithoutGpu = (snapshot: BackendSnapshot): boolean => snapshot.vramTotal === 0

/** True when no call is sent to a backend: it is unhealthy, or its circuit is open. */
export const isOutOfUse = (snapshot: BackendSnapshot): boolean =>
  BackendHealth.guards.Unhealthy(snapshot.health) || snapshot.circuit === "Open"

/** True when a backend is eligible to receive pooled work (not draining, unhealthy, or circuit-open). */
export const isReadyBackend = (snapshot: BackendSnapshot): boolean =>
  !BackendHealth.guards.Draining(snapshot.health) && !isOutOfUse(snapshot)

const hasCapacity = (snapshot: BackendSnapshot): boolean =>
  snapshot.maxQueueDepth === undefined || loadOf(snapshot) < snapshot.maxQueueDepth

/**
 * The `candidates` that can take a call, in the order given, or why none can.
 *
 * A read passes over `maxQueueDepth`, so reads (`GetObjectInfo`, `GetImage`,
 * `DescribeTemplate`, a shared `GetWorkflow`) work while the queues are full.
 */
export const eligibleAmong = (
  candidates: ReadonlyArray<BackendSnapshot>,
  { kind, minVramFree, requiredTags = [] }: EligibilityFilter
): Result.Result<Array.NonEmptyReadonlyArray<BackendSnapshot>, NoAvailableBackend> => {
  const some = (left: ReadonlyArray<BackendSnapshot>, reason: NoBackendReason) =>
    Array.isReadonlyArrayNonEmpty(left)
      ? Result.succeed(left)
      : Result.fail(new NoAvailableBackend({ reason, backendIds: Array.map(candidates, ({ id }) => id) }))
  return Result.gen(function* () {
    const known = yield* some(candidates, NoBackendReason.cases.EmptyPool.make({}))
    const staying = yield* some(
      Array.filter(known, ({ health }) => !BackendHealth.guards.Draining(health)),
      NoBackendReason.cases.AllDraining.make({})
    )
    const healthy = yield* some(
      Array.filter(staying, (each) => !isOutOfUse(each)),
      NoBackendReason.cases.AllUnhealthy.make({})
    )
    const tagged = yield* some(
      Array.filter(healthy, ({ tags }) => hasAllTags(tags, requiredTags)),
      NoBackendReason.cases.NoMatchingTags.make({ requiredTags })
    )
    const withRoom =
      kind === "read"
        ? tagged
        : yield* some(
            Array.filter(tagged, (each) => hasCapacity(each)),
            NoBackendReason.cases.AllBusy.make({ maxQueueDepth: tagged[0].maxQueueDepth })
          )
    return minVramFree === undefined
      ? withRoom
      : yield* some(
          Array.filter(withRoom, ({ vramFree }) => vramFree === undefined || vramFree >= minVramFree),
          NoBackendReason.cases.AllBusy.make({})
        )
  })
}

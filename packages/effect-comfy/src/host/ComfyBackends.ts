/**
 * Manages a pool of isolated ComfyUI backends backed by `LayerMap`, `Layer.fresh`,
 * `FiberMap` monitors, and STM (`TxSubscriptionRef` + `TxRef`).
 *
 * Each backend gets its own `MemoMap` (`Layer.fresh`), isolating its
 * `ComfyConnection` (WebSocket, `clientId`, `PubSub`), `ComfyHttp`, `Prompts`,
 * `Files`, and `Templates` (`specCache`) while sharing outer platform services
 * (`HttpClient`, `Socket.WebSocketConstructor`) and one bounded live preview
 * cache.
 *
 * Requests never touch `LayerMap` with unvalidated client input: membership is
 * checked against the registered pool first, preventing key-cardinality DoS.
 * Calling `invalidate` drops a backend's cached entry immediately while
 * `RcMap`'s refcounting lets every in-flight call or stream finish cleanly
 * before closing the old connection.
 *
 * @since 0.0.3
 */
import {
  Array,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Equal,
  FiberHandle,
  FiberMap,
  Formatter,
  HashMap,
  HashSet,
  Layer,
  LayerMap,
  Number as EffectNumber,
  Option,
  Order,
  Record,
  Ref,
  Result,
  Schema,
  type Scope,
  Semaphore,
  Stream,
  String,
  TxRef,
  TxSubscriptionRef
} from "effect"
import { HttpClient } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { Socket } from "effect/socket"
import * as ComfyConnection from "../ComfyConnection.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import type * as ComfySchema from "../ComfySchema.ts"
import type { BackendProcedures, ProcedureFn } from "../internal/operations.ts"
import * as Previews from "../internal/previews.ts"
import { NoAvailableBackend, NoBackendReason, UnknownBackend } from "./HostError.ts"
import { BackendHealth, BackendId, type BackendSnapshot, BackendTag, type CircuitState } from "./HostSchema.ts"
import {
  type BackendCallbacks,
  BackendEntry,
  type BackendHandle,
  makeBackendLayer,
  makeBackendLayerFromConnection
} from "./internal/backendHandle.ts"
import { type CircuitBreakerOptions, circuitKey, layerCircuitBreaker } from "./internal/circuit.ts"
import { effectiveLoad, filterEligibleSnapshots, healthRank } from "./internal/eligibility.ts"
import { HostHooks, runHook } from "./internal/hooks.ts"
import {
  type CircuitStateOptions,
  type MonitorConfig,
  type MonitorHost,
  type ProbeSuccess,
  probeBackend,
  startBackendMonitor,
  startMonitor,
  watchCircuitBreaker
} from "./internal/monitor.ts"

export type { BackendHandle, BackendProcedures, CircuitBreakerOptions, ProcedureFn }
export { circuitKey, layerCircuitBreaker }

/**
 * One cached live preview frame observed from any backend in the pool.
 *
 * @since 0.0.3
 * @category models
 */
export interface LivePreview {
  readonly format: "jpeg" | "png"
  readonly image: Uint8Array
}

/**
 * Configuration for one ComfyUI backend in a `ComfyBackends` pool.
 *
 * @since 0.0.3
 * @category models
 */
export interface BackendSpec {
  /** Connection options for this ComfyUI server. */
  readonly connection: ComfyConnection.Options
  /** Relative capacity weight for load-aware routing. Must be finite > 0. Default: `1`. */
  readonly weight?: number | undefined
  /** Capability / pool labels (e.g. `["a100", "flux"]`). Validated against `HostSchema.BackendTag`. */
  readonly tags?: ReadonlyArray<string> | undefined
  /** Optional admission cap on `(queueRunning + queuePending + inFlight)`. Must be a positive integer. */
  readonly maxQueueDepth?: number | undefined
  /** Whether to eagerly connect this backend's WebSocket and probe it on startup. Default: `false`. */
  readonly eagerConnect?: boolean | undefined
}

/**
 * Pool-wide options for `ComfyBackends.layer`.
 *
 * @since 0.0.3
 * @category models
 */
export interface PoolOptions {
  /**
   * How long an idle backend layer stays cached before closing. Defaults to
   * `Duration.infinity` so finishing a call never tears down the WebSocket or
   * `specCache`.
   */
  readonly idleTimeToLive?: Duration.Input | undefined
  /**
   * Interval between periodic HTTP reconciliation probes (`GET /queue` and
   * `GET /system_stats`). Set to `false` to disable periodic HTTP polling.
   * Default: `"15 seconds"` in `layer` (`false` in `layerFromConnection`).
   */
  readonly healthCheckInterval?: Duration.Input | false | undefined
  /**
   * Timeout for each health probe request (`GET /queue` + `GET /system_stats`).
   * Must be a positive finite duration. Default: `"5 seconds"`.
   */
  readonly healthCheckTimeout?: Duration.Input | undefined
  /**
   * Number of consecutive failed probes before marking a backend `Unhealthy`
   * (first failure marks it `Degraded`). Must be a positive integer. Default: `2`.
   */
  readonly unhealthyThreshold?: number | undefined
  /**
   * Whether to jitter `healthCheckInterval` across backends so a fleet is not
   * probed in lockstep. Default: `true`.
   */
  readonly jitter?: boolean | undefined
  /**
   * Whether to run one health probe immediately at pool startup instead of
   * waiting one `healthCheckInterval`. Backends with `eagerConnect: true`
   * always probe at startup. Default: `false`.
   */
  readonly initialProbe?: boolean | undefined
  /**
   * Whether health probes should also fetch `/object_info` once per backend to
   * populate `capabilities` for `ComfyRouter.layerCapabilityFilter`.
   * Default: `false`.
   */
  readonly probeCapabilities?: boolean | undefined
}

/**
 * Options for `ComfyBackends.layerFromConnection`.
 *
 * @since 0.0.3
 * @category models
 */
export interface ConnectionPoolOptions extends Omit<PoolOptions, "idleTimeToLive"> {
  /** Opaque backend id for this single connection. Defaults to `defaultBackendId` (`"default"`). */
  readonly id?: string | undefined
}

/**
 * Options for selecting an eligible backend from the pool.
 *
 * @since 0.0.3
 * @category models
 */
export interface SelectionOptions {
  /** Required capability tags: every listed tag must be present on the backend. */
  readonly requiredTags?: ReadonlyArray<string> | undefined
}

/**
 * Default backend id used by `ComfyBackends.layerFromConnection`.
 *
 * @since 0.0.3
 * @category constants
 */
export const defaultBackendId: BackendId = BackendId.make("default")

/**
 * Service managing a pool of ComfyUI backends, their live snapshots, atomic
 * in-flight slot reservations, periodic health probes, circuit-breaker state,
 * and graceful draining.
 *
 * @since 0.0.3
 * @category services
 */
export class ComfyBackends extends Context.Service<
  ComfyBackends,
  {
    /** Checks whether `id` is registered in the pool (never builds a `LayerMap` entry). */
    readonly has: (id: BackendId) => Effect.Effect<boolean>
    /** Registered backend ids in deterministic sorted order. */
    readonly ids: Effect.Effect<ReadonlyArray<BackendId>>
    /** Acquires a scoped lease on one backend via the underlying `LayerMap`. */
    readonly get: (id: BackendId) => Effect.Effect<BackendHandle, UnknownBackend, Scope.Scope>
    /** Current point-in-time snapshots of every registered backend (sorted by `id`). */
    readonly snapshots: Effect.Effect<ReadonlyArray<BackendSnapshot>>
    /** Current snapshot list, then every committed change (from `TxSubscriptionRef`). */
    readonly changes: Stream.Stream<ReadonlyArray<BackendSnapshot>>
    /** Snapshot for one backend. */
    readonly snapshot: (id: BackendId) => Effect.Effect<BackendSnapshot, UnknownBackend>
    /**
     * Atomically checks eligibility (not draining, not unhealthy, circuit not
     * open, below `maxQueueDepth`) and increments `inFlight` inside `Effect.tx`,
     * decrementing when the scope closes.
     */
    readonly reserve: (id: BackendId) => Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope>
    /**
     * Atomically picks the best eligible backend and increments its `inFlight`
     * counter inside `Effect.tx`, decrementing when the scope closes.
     */
    readonly acquireEligible: (options?: SelectionOptions) => Effect.Effect<BackendId, NoAvailableBackend, Scope.Scope>
    /**
     * Runs `run` inside one atomic `Effect.tx` with a `plan` helper that feeds
     * the live `BackendSnapshot` list to an arbitrary `ComfyRouter.route`-style
     * ranker, atomically increments `inFlight` on the primary candidate
     * (`ranked[0]`), and returns the full ranked list for `ExecutionPlan`
     * failover. Releases the primary `inFlight` slot when the enclosing `Scope`
     * closes.
     */
    readonly reserveWithPlan: <A, E, R>(
      run: (
        plan: (
          rank: (
            snapshots: ReadonlyArray<BackendSnapshot>
          ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
        ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
      ) => Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E, R | Scope.Scope>
    /** Marks a backend as draining (no new pooled writes; active streams finish cleanly). */
    readonly drain: (id: BackendId) => Effect.Effect<void, UnknownBackend>
    /** Returns a draining backend to active rotation. */
    readonly undrain: (id: BackendId) => Effect.Effect<void, UnknownBackend>
    /**
     * Invalidates the cached `LayerMap` entry for `id`. Active calls holding a
     * scoped lease finish cleanly before the old resources close (`RcMap`
     * refcounting).
     */
    readonly invalidate: (id: BackendId) => Effect.Effect<void, UnknownBackend>
    /** Triggers one immediate bounded health/queue/VRAM probe of `id` and returns the updated snapshot. */
    readonly probe: (id: BackendId) => Effect.Effect<BackendSnapshot, UnknownBackend>
    /** Updates a backend's cached `queueRunning` and `queuePending` counts from a fresh `/queue` read. */
    readonly reportQueue: (id: BackendId, running: number, pending: number) => Effect.Effect<void>
    /** Cached node class capabilities per backend (populated by `refreshCapabilities`, `probeCapabilities`, or full `GetObjectInfo`). */
    readonly capabilities: Effect.Effect<HashMap.HashMap<BackendId, HashSet.HashSet<string>>>
    /** Records the node classes advertised by `id` from a full `/object_info` response. */
    readonly reportCapabilities: (id: BackendId, nodeClasses: ReadonlyArray<string>) => Effect.Effect<void>
    /** Fetches `/object_info` from `id` outside the health `CircuitBreaker` and updates its cached capability set. */
    readonly refreshCapabilities: (
      id: BackendId
    ) => Effect.Effect<HashSet.HashSet<string>, UnknownBackend | ComfyRequestError>
    /** Optional `CircuitBreaker` attached to this pool. */
    readonly circuitBreaker: Effect.Effect<Option.Option<CircuitBreaker.CircuitBreaker>>
    /** Current epoch-qualified `CircuitBreaker` key for `id`. */
    readonly circuitKeyFor: (id: BackendId) => Effect.Effect<string>
    /**
     * Atomically bumps `id`'s circuit breaker epoch, clears `probeFailures`,
     * and returns an open or degraded circuit immediately to `"Closed"`.
     */
    readonly resetCircuit: (id: BackendId) => Effect.Effect<void, UnknownBackend>
    /**
     * Links an outer `CircuitBreaker` to this pool's snapshots and health
     * probes for the lifetime of the enclosing `Scope` (idempotent if already
     * attached to the same instance).
     */
    readonly attachCircuitBreaker: (breaker: CircuitBreaker.CircuitBreaker) => Effect.Effect<void, never, Scope.Scope>
    /** Latest cached live preview frame observed from any backend in the pool. */
    readonly preview: (promptId: ComfySchema.PromptId) => Effect.Effect<Option.Option<LivePreview>>
  }
>()("effect-comfy/host/ComfyBackends") {}

/**
 * Dynamic pool membership controls provided alongside `ComfyBackends` by
 * `ComfyBackends.layerDynamic` for auto-scaling / ephemeral GPU workers.
 *
 * `update` (when connection options change) and `deregister` call
 * `LayerMap.invalidate(id)` so active streams and in-flight RPCs finish cleanly
 * before the old WebSocket closes. Metadata-only updates (`weight`, `tags`,
 * `maxQueueDepth`) update routing state in place without tearing down healthy
 * connections.
 *
 * @since 0.0.3
 * @category services
 */
export class DynamicComfyBackends extends Context.Service<
  DynamicComfyBackends,
  {
    /** Registers a new backend (or replaces an existing one) and starts its health monitor. */
    readonly register: (id: BackendId, spec: BackendSpec) => Effect.Effect<void>
    /** Updates an existing backend's spec, invalidating its cached `LayerMap` entry only if connection options changed. */
    readonly update: (id: BackendId, spec: BackendSpec) => Effect.Effect<void, UnknownBackend>
    /** Removes a backend from routing, stops its health monitor, and invalidates its `LayerMap` entry. */
    readonly deregister: (id: BackendId) => Effect.Effect<void, UnknownBackend>
  }
>()("effect-comfy/host/DynamicComfyBackends") {}

interface BackendRecord {
  readonly snapshot: BackendSnapshot
  readonly draining: boolean
  readonly probeFailures: number
  readonly lastProbeSucceeded: boolean
  readonly circuit: CircuitState | undefined
  readonly circuitEpoch: number
}

interface ValidatedEntry {
  readonly id: BackendId
  readonly spec: BackendSpec
  readonly weight: number
  readonly tags: ReadonlyArray<BackendTag>
  readonly maxQueueDepth: number | undefined
  readonly eagerConnect: boolean
  readonly record: BackendRecord
}

const decodeBackendId = Schema.decodeUnknownOption(BackendId)
const decodeBackendTag = Schema.decodeUnknownOption(BackendTag)
const sameHealth = Schema.toEquivalence(BackendHealth)

const invalid = (option: string, input: unknown, expected: string) =>
  Effect.die(new ComfyConnection.InvalidOption({ option, value: Formatter.format(input), expected }))

const validateWeight = (id: string, weight: number | undefined): Effect.Effect<number> => {
  const value = weight ?? 1
  return globalThis.Number.isFinite(value) && value > 0
    ? Effect.succeed(value)
    : invalid(`backends["${id}"].weight`, value, "a finite number greater than zero")
}

const validateMaxQueueDepth = (id: string, depth: number | undefined): Effect.Effect<number | undefined> => {
  if (depth === undefined) {
    return Effect.undefined
  }
  return globalThis.Number.isInteger(depth) && depth > 0
    ? Effect.succeed(depth)
    : invalid(`backends["${id}"].maxQueueDepth`, depth, "a positive integer")
}

const validateTags = (
  id: string,
  tags: ReadonlyArray<string> | undefined
): Effect.Effect<ReadonlyArray<BackendTag>> => {
  if (tags === undefined) {
    return Effect.succeed([])
  }
  return Effect.forEach(tags, (tag) =>
    Option.match(decodeBackendTag(tag), {
      onNone: () => invalid(`backends["${id}"].tags`, tag, "a valid BackendTag"),
      onSome: (valid) => Effect.succeed(valid)
    })
  ).pipe(Effect.map((valid) => Array.dedupe(valid)))
}

const validateIdleTtl = (input: Duration.Input | undefined): Effect.Effect<Duration.Duration> => {
  if (input === undefined) {
    return Effect.succeed(Duration.infinity)
  }
  return Option.match(Duration.fromInput(input), {
    onNone: () => invalid("idleTimeToLive", input, "a duration"),
    onSome: (duration) =>
      Duration.isPositive(duration) || Duration.isZero(duration)
        ? Effect.succeed(duration)
        : invalid("idleTimeToLive", input, "a non-negative duration")
  })
}

const validatePositiveFiniteDuration = (option: string, input: Duration.Input): Effect.Effect<Duration.Duration> =>
  Option.match(Duration.fromInput(input), {
    onNone: () => invalid(option, input, "a positive finite duration"),
    onSome: (duration) =>
      Duration.isFinite(duration) && Duration.isPositive(duration)
        ? Effect.succeed(duration)
        : invalid(option, input, "a positive finite duration")
  })

const validateHealthCheckInterval = (
  input: Duration.Input | false | undefined,
  defaultEnabled: boolean
): Effect.Effect<Duration.Duration | false> => {
  if (input === false) {
    return Effect.succeed(false as const)
  }
  if (input === undefined) {
    return Effect.succeed(defaultEnabled ? Duration.seconds(15) : (false as const))
  }
  return validatePositiveFiniteDuration("healthCheckInterval", input)
}

const validateUnhealthyThreshold = (input: number | undefined): Effect.Effect<number> => {
  const value = input ?? 2
  return globalThis.Number.isInteger(value) && value >= 1
    ? Effect.succeed(value)
    : invalid("unhealthyThreshold", value, "a positive integer")
}

const sameDurationInput = (a: Duration.Input | undefined, b: Duration.Input | undefined): boolean => {
  if (a === b) {
    return true
  }
  if (a === undefined || b === undefined) {
    return false
  }
  const da = Duration.fromInput(a)
  const db = Duration.fromInput(b)
  return Option.isSome(da) && Option.isSome(db) && Equal.equals(da.value, db.value)
}

const sameConnection = (a: ComfyConnection.Options, b: ComfyConnection.Options): boolean =>
  a.baseUrl.href === b.baseUrl.href &&
  a.clientId === b.clientId &&
  a.user === b.user &&
  a.reconnect === b.reconnect &&
  sameDurationInput(a.connectTimeout, b.connectTimeout) &&
  sameDurationInput(a.checkAfter, b.checkAfter) &&
  sameDurationInput(a.unreachableAfter, b.unreachableAfter)

const initialSnapshot = (
  id: BackendId,
  weight: number,
  tags: ReadonlyArray<BackendTag>,
  maxQueueDepth: number | undefined
): BackendSnapshot => ({
  id,
  health: BackendHealth.cases.Unknown.make({}),
  connection: ComfyConnection.ConnectionState.cases.Idle.make({}),
  weight,
  tags,
  ...(maxQueueDepth === undefined ? {} : { maxQueueDepth }),
  queueRunning: 0,
  queuePending: 0,
  inFlight: 0
})

const makeInitialRecord = (
  id: BackendId,
  weight: number,
  tags: ReadonlyArray<BackendTag>,
  maxQueueDepth: number | undefined
): BackendRecord => ({
  snapshot: initialSnapshot(id, weight, tags, maxQueueDepth),
  draining: false,
  probeFailures: 0,
  lastProbeSucceeded: false,
  circuit: undefined,
  circuitEpoch: 0
})

const validateEntry = Effect.fnUntraced(function* (rawId: string, spec: BackendSpec): Effect.fn.Return<ValidatedEntry> {
  const decoded = decodeBackendId(rawId)
  if (Option.isNone(decoded)) {
    return yield* invalid(`backends["${rawId}"]`, rawId, "a valid BackendId")
  }
  const weight = yield* validateWeight(rawId, spec.weight)
  const maxQueueDepth = yield* validateMaxQueueDepth(rawId, spec.maxQueueDepth)
  const tags = yield* validateTags(rawId, spec.tags)
  return {
    id: decoded.value,
    spec,
    weight,
    tags,
    maxQueueDepth,
    eagerConnect: spec.eagerConnect ?? false,
    record: makeInitialRecord(decoded.value, weight, tags, maxQueueDepth)
  }
})

const computeHealth = (record: BackendRecord, unhealthyThreshold: number): BackendHealth => {
  if (record.draining) {
    return BackendHealth.cases.Draining.make({})
  }
  if (record.circuit === "Open") {
    return BackendHealth.cases.Unhealthy.make({ reason: "Circuit open" })
  }
  if (ComfyConnection.ConnectionState.guards.GaveUp(record.snapshot.connection)) {
    return BackendHealth.cases.Unhealthy.make({ reason: "WebSocket gave up reconnecting" })
  }
  if (record.probeFailures >= unhealthyThreshold) {
    return BackendHealth.cases.Unhealthy.make({ reason: "Health probe failed" })
  }
  if (record.circuit === "HalfOpen") {
    return BackendHealth.cases.Degraded.make({ reason: "Circuit half-open" })
  }
  if (ComfyConnection.ConnectionState.guards.Reconnecting(record.snapshot.connection)) {
    return BackendHealth.cases.Degraded.make({ reason: "WebSocket reconnecting" })
  }
  if (record.probeFailures > 0) {
    return BackendHealth.cases.Degraded.make({ reason: "Health probe failed" })
  }
  if (ComfyConnection.ConnectionState.guards.Connected(record.snapshot.connection) || record.lastProbeSucceeded) {
    return BackendHealth.cases.Healthy.make({})
  }
  return BackendHealth.cases.Unknown.make({})
}

const finalizeRecord = (nextRaw: BackendRecord, unhealthyThreshold: number): BackendRecord => {
  const nextHealth = computeHealth(nextRaw, unhealthyThreshold)
  const { circuit: _prevCircuit, ...restSnapshot } = nextRaw.snapshot
  return {
    ...nextRaw,
    snapshot: {
      ...restSnapshot,
      health: nextHealth,
      ...(nextRaw.circuit === undefined ? {} : { circuit: nextRaw.circuit })
    }
  }
}

const healthTransition = (
  prev: BackendHealth,
  next: BackendHealth
): Option.Option<readonly [BackendHealth, BackendHealth]> =>
  sameHealth(prev, next) ? Option.none() : Option.some([prev, next] as const)

interface RankedSnapshot {
  readonly snapshot: BackendSnapshot
  readonly rotated: number
}

const byRankLoadAndRotated: Order.Order<RankedSnapshot> = Order.combineAll([
  Order.mapInput(EffectNumber.Order, (item: RankedSnapshot) => healthRank(item.snapshot)),
  Order.mapInput(EffectNumber.Order, (item: RankedSnapshot) => effectiveLoad(item.snapshot)),
  Order.mapInput(EffectNumber.Order, (item: RankedSnapshot) => item.rotated)
])

const byIdOrder: Order.Order<BackendSnapshot> = Order.mapInput(String.Order, (snapshot) => snapshot.id)

const sortedSnapshots = (map: HashMap.HashMap<BackendId, BackendRecord>): ReadonlyArray<BackendSnapshot> =>
  Array.sort(
    Array.map(Array.fromIterable(HashMap.values(map)), (record) => record.snapshot),
    byIdOrder
  )

const buildPool = Effect.fnUntraced(function* <R>(
  initial: ReadonlyArray<readonly [BackendId, BackendRecord]>,
  makeLayerMap: (
    bindCallbacks: (id: BackendId, eagerConnect: boolean) => Effect.Effect<BackendCallbacks>
  ) => Effect.Effect<LayerMap.LayerMap<BackendId, BackendEntry, UnknownBackend>, never, Scope.Scope | R>,
  previewStore: Previews.PreviewStore["Service"],
  monitorConfig: MonitorConfig,
  unhealthyThreshold: number,
  hooks: Option.Option<HostHooks["Service"]>,
  initialBreaker: Option.Option<CircuitBreaker.CircuitBreaker>
) {
  const stateRef = yield* TxSubscriptionRef.make(HashMap.fromIterable(initial))
  const generationsRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  // Pool-wide monotonic floor per BackendId (never cleared on removal) so a
  // reset or re-registered backend never collides with old breaker keys.
  const circuitEpochFloorRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  const capabilitiesRef = yield* TxRef.make(HashMap.empty<BackendId, HashSet.HashSet<string>>())
  const cursorRef = yield* TxRef.make(0)
  const breakerRef = yield* Ref.make(initialBreaker)
  const watcherHandle = yield* FiberHandle.make<void>()

  const bumpGenerationTx = (id: BackendId): Effect.Effect<number> =>
    TxRef.modify(generationsRef, (map) => {
      const next = Option.getOrElse(HashMap.get(map, id), () => 0) + 1
      return [next, HashMap.set(map, id, next)]
    })

  const bumpGeneration = (id: BackendId): Effect.Effect<number> => Effect.tx(bumpGenerationTx(id))

  const circuitKeyAndEpoch = (id: BackendId): Effect.Effect<{ readonly key: string; readonly epoch: number }> =>
    Effect.tx(
      Effect.gen(function* () {
        const map = yield* TxSubscriptionRef.get(stateRef)
        const found = HashMap.get(map, id)
        const epoch = Option.isSome(found)
          ? found.value.circuitEpoch
          : Option.getOrElse(HashMap.get(yield* TxRef.get(circuitEpochFloorRef), id), () => 0)
        return { key: circuitKey(id, epoch), epoch }
      })
    )

  const circuitKeyFor = (id: BackendId): Effect.Effect<string> =>
    Effect.map(circuitKeyAndEpoch(id), (entry) => entry.key)

  const reportCapabilities = (id: BackendId, nodeClasses: ReadonlyArray<string>): Effect.Effect<void> =>
    Effect.tx(
      Effect.gen(function* () {
        if (!HashMap.has(yield* TxSubscriptionRef.get(stateRef), id)) {
          return
        }
        yield* TxRef.update(capabilitiesRef, (map) => HashMap.set(map, id, HashSet.fromIterable(nodeClasses)))
      })
    )

  const notifyHealthChange = (
    id: BackendId,
    transition: Option.Option<readonly [BackendHealth, BackendHealth]>
  ): Effect.Effect<void> =>
    Option.isSome(transition)
      ? runHook(hooks, (service) => service.onBackendHealthChange?.(id, transition.value[0], transition.value[1]))
      : Effect.void

  const updateRecord = (
    id: BackendId,
    mutate: (record: BackendRecord) => BackendRecord,
    expectedGeneration?: number,
    onCommitTx?: (prev: BackendRecord, next: BackendRecord) => Effect.Effect<void>
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const transition = yield* Effect.tx(
        Effect.gen(function* () {
          if (expectedGeneration !== undefined) {
            const currentGen = Option.getOrElse(HashMap.get(yield* TxRef.get(generationsRef), id), () => 0)
            if (currentGen !== expectedGeneration) {
              return Option.none<readonly [BackendHealth, BackendHealth]>()
            }
          }
          const map = yield* TxSubscriptionRef.get(stateRef)
          const found = HashMap.get(map, id)
          if (Option.isNone(found)) {
            return Option.none<readonly [BackendHealth, BackendHealth]>()
          }
          const prev = found.value
          const nextRaw = mutate(prev)
          if (nextRaw === prev) {
            return Option.none<readonly [BackendHealth, BackendHealth]>()
          }
          const nextRecord = finalizeRecord(nextRaw, unhealthyThreshold)
          yield* TxSubscriptionRef.set(stateRef, HashMap.set(map, id, nextRecord))
          if (onCommitTx !== undefined) {
            yield* onCommitTx(prev, nextRecord)
          }
          return healthTransition(prev.snapshot.health, nextRecord.snapshot.health)
        })
      )
      yield* notifyHealthChange(id, transition)
    })

  const updateRecordOrFail = (
    id: BackendId,
    mutateTx: (record: BackendRecord) => Effect.Effect<BackendRecord>
  ): Effect.Effect<void, UnknownBackend> =>
    Effect.gen(function* () {
      const transition = yield* Effect.tx(
        Effect.gen(function* () {
          const map = yield* TxSubscriptionRef.get(stateRef)
          const found = HashMap.get(map, id)
          if (Option.isNone(found)) {
            return yield* new UnknownBackend({ backendId: id })
          }
          const prev = found.value
          const nextRaw = yield* mutateTx(prev)
          if (nextRaw === prev) {
            return Option.none<readonly [BackendHealth, BackendHealth]>()
          }
          const nextRecord = finalizeRecord(nextRaw, unhealthyThreshold)
          yield* TxSubscriptionRef.set(stateRef, HashMap.set(map, id, nextRecord))
          return healthTransition(prev.snapshot.health, nextRecord.snapshot.health)
        })
      )
      yield* notifyHealthChange(id, transition)
    })

  const onConnectionState = (
    id: BackendId,
    generation: number,
    connection: ComfyConnection.ConnectionState
  ): Effect.Effect<void> =>
    Effect.flatMap(DateTime.now, (now) =>
      updateRecord(
        id,
        (record) => {
          const lastSeen = ComfyConnection.ConnectionState.guards.Connected(connection) ? now : record.snapshot.lastSeen
          return {
            ...record,
            snapshot: {
              ...record.snapshot,
              connection,
              ...(lastSeen === undefined ? {} : { lastSeen })
            }
          }
        },
        generation,
        // Clear cached capabilities on reconnect so newly installed custom nodes get re-probed.
        (prev) =>
          ComfyConnection.ConnectionState.guards.Connected(connection) &&
          (ComfyConnection.ConnectionState.guards.Reconnecting(prev.snapshot.connection) ||
            ComfyConnection.ConnectionState.guards.GaveUp(prev.snapshot.connection))
            ? TxRef.update(capabilitiesRef, (caps) => HashMap.remove(caps, id))
            : Effect.void
      )
    )

  const onQueueRemaining = (id: BackendId, generation: number, queueRemaining: number): Effect.Effect<void> =>
    Effect.flatMap(DateTime.now, (now) =>
      updateRecord(
        id,
        (record) => {
          const total = Math.max(0, queueRemaining)
          const queueRunning =
            total === 0 ? 0 : Math.min(record.snapshot.queueRunning > 0 ? record.snapshot.queueRunning : 1, total)
          const queuePending = Math.max(0, total - queueRunning)
          return {
            ...record,
            snapshot: {
              ...record.snapshot,
              queueRunning,
              queuePending,
              lastSeen: now
            }
          }
        },
        generation
      )
    )

  const bindCallbacks = (id: BackendId, eagerConnect: boolean): Effect.Effect<BackendCallbacks> =>
    Effect.map(bumpGeneration(id), (generation) => ({
      onConnectionState: (state) => onConnectionState(id, generation, state),
      onQueueRemaining: (remaining) => onQueueRemaining(id, generation, remaining),
      eagerConnect
    }))

  const onProbeSuccess = (id: BackendId, result: ProbeSuccess): Effect.Effect<void> =>
    updateRecord(id, (record) => ({
      ...record,
      probeFailures: 0,
      lastProbeSucceeded: true,
      snapshot: {
        ...record.snapshot,
        queueRunning: result.queueRunning,
        queuePending: result.queuePending,
        ...(result.vramTotal === undefined ? {} : { vramTotal: result.vramTotal }),
        ...(result.vramFree === undefined ? {} : { vramFree: result.vramFree }),
        ...(result.comfyuiVersion === undefined ? {} : { comfyuiVersion: result.comfyuiVersion }),
        lastSeen: result.observedAt
      }
    }))

  const onProbeFailure = (id: BackendId, expectedEpoch: number): Effect.Effect<void> =>
    updateRecord(id, (record) =>
      record.circuitEpoch !== expectedEpoch
        ? record
        : {
            ...record,
            probeFailures: EffectNumber.increment(record.probeFailures),
            lastProbeSucceeded: false
          }
    )

  const onCircuitState = (id: BackendId, circuit: CircuitState, options: CircuitStateOptions): Effect.Effect<void> =>
    updateRecord(id, (record) => {
      if (record.circuitEpoch !== options.expectedEpoch) {
        return record
      }
      if (options.onlyIfOpen === true && record.circuit !== "Open") {
        return record
      }
      if (circuit === "Closed") {
        const recovered = record.circuit === "Open" || record.circuit === "HalfOpen"
        return {
          ...record,
          circuit,
          probeFailures: 0,
          lastProbeSucceeded: recovered ? true : record.lastProbeSucceeded
        }
      }
      return {
        ...record,
        circuit
      }
    })

  const reportQueue = (id: BackendId, running: number, pending: number): Effect.Effect<void> =>
    Effect.flatMap(DateTime.now, (now) =>
      updateRecord(id, (record) => ({
        ...record,
        snapshot: {
          ...record.snapshot,
          queueRunning: Math.max(0, running),
          queuePending: Math.max(0, pending),
          lastSeen: now
        }
      }))
    )

  const layerMap = yield* makeLayerMap((id, eagerConnect) => bindCallbacks(id, eagerConnect))

  const has = (id: BackendId): Effect.Effect<boolean> =>
    Effect.map(TxSubscriptionRef.get(stateRef), (map) => HashMap.has(map, id))

  const ids: Effect.Effect<ReadonlyArray<BackendId>> = Effect.map(TxSubscriptionRef.get(stateRef), (map) =>
    Array.sort(Array.fromIterable(HashMap.keys(map)), String.Order)
  )

  const get = (id: BackendId): Effect.Effect<BackendHandle, UnknownBackend, Scope.Scope> =>
    Effect.gen(function* () {
      if (!(yield* has(id))) {
        return yield* new UnknownBackend({ backendId: id })
      }
      const context = yield* layerMap.contextEffect(id)
      return Context.get(context, BackendEntry)
    })

  const snapshots: Effect.Effect<ReadonlyArray<BackendSnapshot>> = Effect.map(TxSubscriptionRef.get(stateRef), (map) =>
    sortedSnapshots(map)
  )

  const changes: Stream.Stream<ReadonlyArray<BackendSnapshot>> = TxSubscriptionRef.changesStream(stateRef).pipe(
    Stream.map((map) => sortedSnapshots(map))
  )

  const snapshot = (id: BackendId): Effect.Effect<BackendSnapshot, UnknownBackend> =>
    Effect.flatMap(TxSubscriptionRef.get(stateRef), (map) =>
      Option.match(HashMap.get(map, id), {
        onNone: () => Effect.fail(new UnknownBackend({ backendId: id })),
        onSome: (record) => Effect.succeed(record.snapshot)
      })
    )

  const incrementInFlightTx = (id: BackendId, map: HashMap.HashMap<BackendId, BackendRecord>) =>
    TxSubscriptionRef.set(
      stateRef,
      HashMap.modify(map, id, (record) => ({
        ...record,
        snapshot: {
          ...record.snapshot,
          inFlight: EffectNumber.increment(record.snapshot.inFlight)
        }
      }))
    )

  const decrementInFlight = (id: BackendId): Effect.Effect<void> =>
    TxSubscriptionRef.update(stateRef, (map) =>
      HashMap.modify(map, id, (record) => ({
        ...record,
        snapshot: {
          ...record.snapshot,
          inFlight: Math.max(0, record.snapshot.inFlight - 1)
        }
      }))
    )

  const checkEligibleForReserve = (found: BackendRecord): Effect.Effect<void, NoAvailableBackend> =>
    Effect.asVoid(filterEligibleSnapshots([found.snapshot], { kind: "write" }))

  const reserve = (id: BackendId): Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope> =>
    Effect.acquireRelease(
      Effect.tx(
        Effect.gen(function* () {
          const map = yield* TxSubscriptionRef.get(stateRef)
          const found = HashMap.get(map, id)
          if (Option.isNone(found)) {
            return yield* new UnknownBackend({ backendId: id })
          }
          yield* checkEligibleForReserve(found.value)
          return yield* incrementInFlightTx(id, map)
        })
      ),
      () => decrementInFlight(id)
    )

  const defaultRankTx = (
    all: ReadonlyArray<BackendSnapshot>,
    options?: SelectionOptions
  ): Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend> =>
    Effect.gen(function* () {
      const withCapacity = yield* filterEligibleSnapshots(all, {
        kind: "write",
        requiredTags: options?.requiredTags
      })
      // Deterministic cursor breaks exact ties evenly across idle backends so
      // concurrent requests never pile onto backend #0.
      const cursor = yield* TxRef.modify(cursorRef, (n) => [n, EffectNumber.increment(n)])
      const start = cursor % withCapacity.length
      const indexed = Array.map(withCapacity, (snap, index): RankedSnapshot => ({
        snapshot: snap,
        rotated: (index - start + withCapacity.length) % withCapacity.length
      }))
      const ordered = Array.sort(indexed, byRankLoadAndRotated)
      return Array.map(ordered, (item) => item.snapshot.id)
    })

  const reserveWithPlan = <A, E, R2>(
    run: (
      plan: (
        rank: (
          snapshots: ReadonlyArray<BackendSnapshot>
        ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
      ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
    ) => Effect.Effect<A, E, R2>
  ): Effect.Effect<A, E, R2 | Scope.Scope> =>
    Effect.map(
      Effect.acquireRelease(
        Effect.tx(
          Effect.gen(function* () {
            const claimed = yield* TxRef.make<ReadonlyArray<BackendId>>([])
            const plan = (
              rank: (
                snapshots: ReadonlyArray<BackendSnapshot>
              ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
            ): Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend> =>
              Effect.gen(function* () {
                const map = yield* TxSubscriptionRef.get(stateRef)
                const all = sortedSnapshots(map)
                const ranked = Array.dedupe(yield* rank(all))
                let firstFailure: Option.Option<NoAvailableBackend> = Option.none()
                for (const [index, candidate] of ranked.entries()) {
                  const found = HashMap.get(map, candidate)
                  if (Option.isNone(found)) {
                    if (Option.isNone(firstFailure)) {
                      firstFailure = Option.some(
                        new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
                      )
                    }
                    continue
                  }
                  const eligible = yield* Effect.result(checkEligibleForReserve(found.value))
                  if (Result.isSuccess(eligible)) {
                    yield* incrementInFlightTx(candidate, map)
                    yield* TxRef.update(claimed, (prev) => [...prev, candidate])
                    const remaining: Array.NonEmptyReadonlyArray<BackendId> = [
                      candidate,
                      ...Array.drop(ranked, index + 1)
                    ]
                    return remaining
                  }
                  if (Option.isNone(firstFailure)) {
                    firstFailure = Option.some(eligible.failure)
                  }
                }
                return yield* Option.getOrElse(
                  firstFailure,
                  () => new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
                )
              })
            const value = yield* run((rank) => plan(rank))
            const reserved = yield* TxRef.get(claimed)
            return { value, reserved }
          })
        ),
        ({ reserved }) => Effect.forEach(reserved, (id) => decrementInFlight(id), { discard: true })
      ),
      ({ value }) => value
    )

  const acquireEligible = (options?: SelectionOptions): Effect.Effect<BackendId, NoAvailableBackend, Scope.Scope> =>
    reserveWithPlan((plan) =>
      Effect.map(
        plan((all) => defaultRankTx(all, options)),
        (ranked) => ranked[0]
      )
    )

  const drain = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    updateRecordOrFail(id, (record) => Effect.succeed({ ...record, draining: true }))

  const undrain = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    updateRecordOrFail(id, (record) => Effect.succeed({ ...record, draining: false }))

  const invalidate = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    Effect.gen(function* () {
      yield* Effect.tx(
        Effect.gen(function* () {
          if (!HashMap.has(yield* TxSubscriptionRef.get(stateRef), id)) {
            return yield* new UnknownBackend({ backendId: id })
          }
          yield* bumpGenerationTx(id)
          return yield* TxRef.update(capabilitiesRef, (map) => HashMap.remove(map, id))
        })
      )
      return yield* layerMap.invalidate(id)
    })

  const resetCircuit = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    Effect.flatMap(Ref.get(breakerRef), (breaker) =>
      updateRecordOrFail(id, (prev) =>
        Effect.gen(function* () {
          const floors = yield* TxRef.get(circuitEpochFloorRef)
          const floor = Option.getOrElse(HashMap.get(floors, id), () => 0)
          const nextEpoch = Math.max(prev.circuitEpoch, floor) + 1
          yield* TxRef.set(circuitEpochFloorRef, HashMap.set(floors, id, nextEpoch))
          return {
            ...prev,
            circuitEpoch: nextEpoch,
            probeFailures: 0,
            circuit: Option.isSome(breaker) ? "Closed" : prev.circuit
          }
        })
      )
    )

  const refreshCapabilities = (
    id: BackendId
  ): Effect.Effect<HashSet.HashSet<string>, UnknownBackend | ComfyRequestError> =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* get(id)
        const info = yield* handle.procedures.GetObjectInfo({})
        const classes = Record.keys(info)
        yield* reportCapabilities(id, classes)
        return HashSet.fromIterable(classes)
      })
    )

  const monitorHost: MonitorHost = {
    get,
    getBreaker: Ref.get(breakerRef),
    circuitKeyAndEpoch,
    onProbeSuccess,
    onProbeFailure,
    onCapabilities: reportCapabilities,
    hasCapabilities: (id: BackendId) => Effect.map(TxRef.get(capabilitiesRef), (map) => HashMap.has(map, id))
  }

  const probe = (id: BackendId): Effect.Effect<BackendSnapshot, UnknownBackend> =>
    Effect.gen(function* () {
      if (!(yield* has(id))) {
        return yield* new UnknownBackend({ backendId: id })
      }
      yield* probeBackend(monitorHost, monitorConfig.healthCheckTimeout, id, monitorConfig.probeCapabilities)
      return yield* snapshot(id)
    })

  const startBreakerWatch = (breaker: CircuitBreaker.CircuitBreaker): Effect.Effect<void> =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>()
      const currentIds = yield* ids
      yield* FiberHandle.run(
        watcherHandle,
        Effect.scoped(
          Effect.gen(function* () {
            yield* watchCircuitBreaker(
              currentIds,
              breaker,
              (id) => circuitKeyAndEpoch(id),
              (id, state, opts) => onCircuitState(id, state, opts)
            )
            yield* Deferred.succeed(ready, undefined)
            return yield* Effect.never
          })
        )
      )
      yield* Deferred.await(ready)
    })

  const attachCircuitBreaker = (breaker: CircuitBreaker.CircuitBreaker): Effect.Effect<void, never, Scope.Scope> =>
    Effect.gen(function* () {
      const current = yield* Ref.get(breakerRef)
      if (Option.exists(current, (existing) => existing === breaker)) {
        return
      }
      yield* Ref.set(breakerRef, Option.some(breaker))
      yield* startBreakerWatch(breaker)
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const active = yield* Ref.get(breakerRef)
          if (!Option.exists(active, (existing) => existing === breaker)) {
            return
          }
          yield* Ref.set(breakerRef, initialBreaker)
          if (Option.isSome(initialBreaker)) {
            yield* startBreakerWatch(initialBreaker.value)
          } else {
            yield* FiberHandle.clear(watcherHandle)
            const transitions = yield* Effect.tx(
              Effect.gen(function* () {
                const map = yield* TxSubscriptionRef.get(stateRef)
                let nextMap = map
                const changed: Array<readonly [BackendId, BackendHealth, BackendHealth]> = []
                for (const [id, prev] of HashMap.entries(map)) {
                  if (prev.circuit === undefined) {
                    continue
                  }
                  const nextRecord = finalizeRecord({ ...prev, circuit: undefined }, unhealthyThreshold)
                  nextMap = HashMap.set(nextMap, id, nextRecord)
                  if (!sameHealth(prev.snapshot.health, nextRecord.snapshot.health)) {
                    changed.push([id, prev.snapshot.health, nextRecord.snapshot.health])
                  }
                }
                if (nextMap !== map) {
                  yield* TxSubscriptionRef.set(stateRef, nextMap)
                }
                return changed
              })
            )
            yield* Effect.forEach(
              transitions,
              ([id, from, to]) => runHook(hooks, (service) => service.onBackendHealthChange?.(id, from, to)),
              { discard: true }
            )
          }
        })
      )
    })

  if (Option.isSome(initialBreaker)) {
    yield* startBreakerWatch(initialBreaker.value)
  }

  const probeFibers = yield* startMonitor(
    Array.map(initial, ([id]) => id),
    monitorConfig,
    monitorHost
  )

  const service = ComfyBackends.of({
    has,
    ids,
    get,
    snapshots,
    changes,
    snapshot,
    reserve,
    acquireEligible,
    reserveWithPlan,
    drain,
    undrain,
    invalidate,
    probe,
    reportQueue,
    capabilities: TxRef.get(capabilitiesRef),
    reportCapabilities,
    refreshCapabilities,
    circuitBreaker: Ref.get(breakerRef),
    circuitKeyFor,
    resetCircuit,
    attachCircuitBreaker,
    preview: (promptId) => previewStore.get(promptId)
  })

  return {
    service,
    stateRef,
    capabilitiesRef,
    circuitEpochFloorRef,
    bumpGenerationTx,
    notifyHealthChange,
    probeFibers,
    layerMap,
    monitorHost,
    unhealthyThreshold
  }
})

const resolvePoolSetup = Effect.fnUntraced(function* (
  options: Omit<PoolOptions, "idleTimeToLive"> | undefined,
  eagerIds: HashSet.HashSet<BackendId>,
  defaultHealthCheckEnabled: boolean
) {
  const healthCheckInterval = yield* validateHealthCheckInterval(
    options?.healthCheckInterval,
    defaultHealthCheckEnabled
  )
  const healthCheckTimeout = yield* validatePositiveFiniteDuration(
    "healthCheckTimeout",
    options?.healthCheckTimeout ?? Duration.seconds(5)
  )
  const unhealthyThreshold = yield* validateUnhealthyThreshold(options?.unhealthyThreshold)
  const existingPreviews = yield* Effect.serviceOption(Previews.PreviewStore)
  const previewStore = Option.isSome(existingPreviews) ? existingPreviews.value : yield* Previews.make()
  const hooks = yield* Effect.serviceOption(HostHooks)
  const initialBreaker = yield* Effect.serviceOption(CircuitBreaker.CircuitBreaker)
  const monitorConfig: MonitorConfig = {
    healthCheckInterval,
    healthCheckTimeout,
    jitter: options?.jitter ?? true,
    initialProbe: options?.initialProbe ?? false,
    eagerIds,
    probeCapabilities: options?.probeCapabilities ?? false
  }
  return { previewStore, hooks, initialBreaker, unhealthyThreshold, monitorConfig }
})

const backendEntryLayerFor = (
  specs: HashMap.HashMap<BackendId, ValidatedEntry>,
  id: BackendId,
  previewStore: Previews.PreviewStore["Service"],
  backendPlatform: Layer.Layer<HttpClient.HttpClient | Socket.WebSocketConstructor>,
  bindCallbacks: (id: BackendId, eagerConnect: boolean) => Effect.Effect<BackendCallbacks>
): Layer.Layer<BackendEntry, UnknownBackend> =>
  Option.match(HashMap.get(specs, id), {
    onNone: () => Layer.effect(BackendEntry, Effect.fail(new UnknownBackend({ backendId: id }))),
    onSome: ({ eagerConnect, spec }) =>
      makeBackendLayer(id, spec.connection, previewStore, bindCallbacks(id, eagerConnect)).pipe(
        Layer.provide(backendPlatform)
      )
  })

const makeManagedPool = Effect.fnUntraced(function* (
  entries: ReadonlyArray<readonly [string, BackendSpec]>,
  options: PoolOptions | undefined,
  buildLayerMap: (
    validated: ReadonlyArray<ValidatedEntry>,
    previewStore: Previews.PreviewStore["Service"],
    backendPlatform: Layer.Layer<HttpClient.HttpClient | Socket.WebSocketConstructor>,
    idleTimeToLive: Duration.Duration,
    bindCallbacks: (id: BackendId, eagerConnect: boolean) => Effect.Effect<BackendCallbacks>
  ) => Effect.Effect<LayerMap.LayerMap<BackendId, BackendEntry, UnknownBackend>, never, Scope.Scope>
) {
  const idleTimeToLive = yield* validateIdleTtl(options?.idleTimeToLive)
  const validated = yield* Effect.forEach(entries, ([rawId, spec]) => validateEntry(rawId, spec))
  const eagerIds = HashSet.fromIterable(
    Array.map(
      Array.filter(validated, (item) => item.eagerConnect),
      (item) => item.id
    )
  )
  const { hooks, initialBreaker, monitorConfig, previewStore, unhealthyThreshold } = yield* resolvePoolSetup(
    options,
    eagerIds,
    true
  )
  // Pin the platform services provided to the pool inside each backend layer so
  // `RcMap.get`'s caller-context merge cannot overwrite the pool's `HttpClient`
  // or `WebSocketConstructor` with a caller's own.
  const httpClient = yield* HttpClient.HttpClient
  const webSocketConstructor = yield* Socket.WebSocketConstructor
  const backendPlatform = Layer.merge(
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)
  )
  const pool = yield* buildPool(
    Array.map(validated, (item) => [item.id, item.record] as const),
    (bindCallbacks) => buildLayerMap(validated, previewStore, backendPlatform, idleTimeToLive, bindCallbacks),
    previewStore,
    monitorConfig,
    unhealthyThreshold,
    hooks,
    initialBreaker
  )
  return { pool, validated, monitorConfig }
})

/**
 * Static pool of named ComfyUI backends.
 *
 * Reads optional `HostHooks` and `CircuitBreaker.CircuitBreaker` from context
 * via `Effect.serviceOption` when provided.
 *
 * Dies with `ComfyConnection.InvalidOption` when `backends` is empty, any key
 * is not a valid `BackendId`, any `weight` is not finite and positive, any
 * `maxQueueDepth` is not a positive integer, any tag is not a valid
 * `BackendTag`, or any pool timing/threshold option is invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layer = (
  backends: Readonly<Record<string, BackendSpec>>,
  options?: PoolOptions
): Layer.Layer<ComfyBackends, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.effect(
    ComfyBackends,
    Effect.gen(function* () {
      const entries = Record.toEntries(backends)
      if (!Array.isReadonlyArrayNonEmpty(entries)) {
        return yield* invalid("backends", backends, "at least one named ComfyUI backend")
      }
      const { pool } = yield* makeManagedPool(
        entries,
        options,
        (validated, previewStore, backendPlatform, idleTimeToLive, bindCallbacks) => {
          const specById = HashMap.fromIterable(Array.map(validated, (item) => [item.id, item] as const))
          return LayerMap.make(
            (id: BackendId) => backendEntryLayerFor(specById, id, previewStore, backendPlatform, bindCallbacks),
            { idleTimeToLive }
          )
        }
      )
      return pool.service
    })
  )

/**
 * Dynamic pool of ComfyUI backends supporting runtime `register`, `update`,
 * and `deregister` for auto-scaling / ephemeral GPU workers.
 *
 * Provides both `ComfyBackends` and `DynamicComfyBackends`. Unlike `layer`,
 * `initial` may be empty (`{}`) and backends may join or leave at runtime;
 * `update` (on connection changes) and `deregister` invalidate `LayerMap`
 * entries cleanly so active streams finish before old connections close.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerDynamic = (
  initial: Readonly<Record<string, BackendSpec>> = {},
  options?: PoolOptions
): Layer.Layer<ComfyBackends | DynamicComfyBackends, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const specsRef = yield* Ref.make(HashMap.empty<BackendId, ValidatedEntry>())
      const mutationLock = yield* Semaphore.make(1)
      const { monitorConfig, pool } = yield* makeManagedPool(
        Record.toEntries(initial),
        options,
        (validated, previewStore, backendPlatform, idleTimeToLive, bindCallbacks) =>
          Effect.andThen(
            Ref.set(specsRef, HashMap.fromIterable(Array.map(validated, (item) => [item.id, item] as const))),
            LayerMap.make(
              (id: BackendId) =>
                Layer.unwrap(
                  Effect.map(Ref.get(specsRef), (map) =>
                    backendEntryLayerFor(map, id, previewStore, backendPlatform, bindCallbacks)
                  )
                ),
              { idleTimeToLive }
            )
          )
      )

      const applyRegistrationLocked = (
        id: BackendId,
        spec: BackendSpec,
        prevSpec: Option.Option<ValidatedEntry>
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const entry = yield* validateEntry(id, spec)
          const connectionChanged =
            Option.isNone(prevSpec) || !sameConnection(prevSpec.value.spec.connection, spec.connection)
          const eagerChanged = Option.isNone(prevSpec) || prevSpec.value.eagerConnect !== entry.eagerConnect

          yield* Ref.update(specsRef, (map) => HashMap.set(map, id, entry))

          const transition = yield* Effect.tx(
            Effect.gen(function* () {
              const map = yield* TxSubscriptionRef.get(pool.stateRef)
              const prev = HashMap.get(map, id)
              const floors = yield* TxRef.get(pool.circuitEpochFloorRef)
              const floor = Option.getOrElse(HashMap.get(floors, id), () => 0)

              if (Option.isNone(prev)) {
                yield* pool.bumpGenerationTx(id)
                yield* TxRef.update(pool.capabilitiesRef, (caps) => HashMap.remove(caps, id))
                const nextRecord: BackendRecord = {
                  ...entry.record,
                  circuitEpoch: floor
                }
                yield* TxSubscriptionRef.set(pool.stateRef, HashMap.set(map, id, nextRecord))
                return Option.none<readonly [BackendHealth, BackendHealth]>()
              }

              const old = prev.value
              if (connectionChanged) {
                const nextEpoch = Math.max(old.circuitEpoch, floor) + 1
                yield* TxRef.set(pool.circuitEpochFloorRef, HashMap.set(floors, id, nextEpoch))
                yield* pool.bumpGenerationTx(id)
                yield* TxRef.update(pool.capabilitiesRef, (caps) => HashMap.remove(caps, id))
                const fresh = initialSnapshot(id, entry.weight, entry.tags, entry.maxQueueDepth)
                const nextRecord = finalizeRecord(
                  {
                    snapshot: { ...fresh, inFlight: old.snapshot.inFlight },
                    draining: old.draining,
                    probeFailures: 0,
                    lastProbeSucceeded: false,
                    circuit: undefined,
                    circuitEpoch: nextEpoch
                  },
                  pool.unhealthyThreshold
                )
                yield* TxSubscriptionRef.set(pool.stateRef, HashMap.set(map, id, nextRecord))
                return healthTransition(old.snapshot.health, nextRecord.snapshot.health)
              }

              // Metadata-only update: preserve connection, health, circuit, and
              // capabilities while replacing weight, tags, and maxQueueDepth cleanly.
              const { maxQueueDepth: _prevDepth, ...restSnapshot } = old.snapshot
              const nextRecord: BackendRecord = {
                ...old,
                snapshot: {
                  ...restSnapshot,
                  weight: entry.weight,
                  tags: entry.tags,
                  ...(entry.maxQueueDepth === undefined ? {} : { maxQueueDepth: entry.maxQueueDepth })
                }
              }
              yield* TxSubscriptionRef.set(pool.stateRef, HashMap.set(map, id, nextRecord))
              return Option.none<readonly [BackendHealth, BackendHealth]>()
            })
          )

          yield* pool.notifyHealthChange(id, transition)

          if (connectionChanged) {
            // Always invalidate on new or connection-changed entries so any
            // previously cached failure or stale connection in LayerMap clears.
            yield* pool.layerMap.invalidate(id)
          }
          if (connectionChanged || eagerChanged) {
            yield* startBackendMonitor(pool.probeFibers, id, entry.eagerConnect, monitorConfig, pool.monitorHost)
          }
        })

      const dynamic = DynamicComfyBackends.of({
        register: (id, spec) =>
          mutationLock.withPermits(1)(
            Effect.flatMap(Ref.get(specsRef), (map) => applyRegistrationLocked(id, spec, HashMap.get(map, id)))
          ),

        update: (id, spec) =>
          mutationLock.withPermits(1)(
            Effect.gen(function* () {
              const prevSpec = HashMap.get(yield* Ref.get(specsRef), id)
              if (Option.isNone(prevSpec)) {
                return yield* new UnknownBackend({ backendId: id })
              }
              return yield* applyRegistrationLocked(id, spec, prevSpec)
            })
          ),

        deregister: (id) =>
          mutationLock.withPermits(1)(
            Effect.gen(function* () {
              yield* Effect.tx(
                Effect.gen(function* () {
                  const map = yield* TxSubscriptionRef.get(pool.stateRef)
                  const found = HashMap.get(map, id)
                  if (Option.isNone(found)) {
                    return yield* new UnknownBackend({ backendId: id })
                  }
                  const floors = yield* TxRef.get(pool.circuitEpochFloorRef)
                  const floor = Option.getOrElse(HashMap.get(floors, id), () => 0)
                  const nextFloor = Math.max(found.value.circuitEpoch, floor) + 1
                  yield* TxRef.set(pool.circuitEpochFloorRef, HashMap.set(floors, id, nextFloor))
                  yield* pool.bumpGenerationTx(id)
                  yield* TxRef.update(pool.capabilitiesRef, (caps) => HashMap.remove(caps, id))
                  yield* TxSubscriptionRef.set(pool.stateRef, HashMap.remove(map, id))
                  return undefined
                })
              )
              yield* Ref.update(specsRef, (map) => HashMap.remove(map, id))
              yield* FiberMap.remove(pool.probeFibers, id)
              return yield* pool.layerMap.invalidate(id)
            })
          )
      })

      return Context.make(ComfyBackends, pool.service).pipe(Context.add(DynamicComfyBackends, dynamic))
    })
  )

/**
 * Adapts a single `ComfyConnection` into a one-backend `ComfyBackends` pool so
 * `MultiHost` can serve a single ComfyUI server with identical semantics to
 * `ComfyHost`.
 *
 * Dies with `ComfyConnection.InvalidOption` when `options.id` is not a valid
 * `BackendId` or any pool timing/threshold option is invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerFromConnection = (
  options?: ConnectionPoolOptions
): Layer.Layer<ComfyBackends, never, ComfyConnection.ComfyConnection> =>
  Layer.effect(
    ComfyBackends,
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const rawId = options?.id ?? defaultBackendId
      const decodedId = decodeBackendId(rawId)
      if (Option.isNone(decodedId)) {
        return yield* invalid("id", rawId, "a valid BackendId")
      }
      const id = decodedId.value
      const { hooks, initialBreaker, monitorConfig, previewStore, unhealthyThreshold } = yield* resolvePoolSetup(
        options,
        HashSet.empty(),
        false
      )
      const record = makeInitialRecord(id, 1, [], undefined)
      const pool = yield* buildPool(
        [[id, record]],
        (bindCallbacks) =>
          LayerMap.make(
            (key: BackendId) =>
              key === id
                ? makeBackendLayerFromConnection(id, connection, previewStore, bindCallbacks(id, false))
                : Layer.effect(BackendEntry, Effect.fail(new UnknownBackend({ backendId: key }))),
            { idleTimeToLive: Duration.infinity }
          ),
        previewStore,
        monitorConfig,
        unhealthyThreshold,
        hooks,
        initialBreaker
      )
      return pool.service
    })
  )

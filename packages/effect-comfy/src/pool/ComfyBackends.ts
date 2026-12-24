/**
 * Manages a pool of isolated ComfyUI backends backed by `LayerMap`, `Layer.fresh`,
 * `FiberMap` monitors, and STM (`TxSubscriptionRef` + `TxRef`).
 *
 * Each backend gets its own `MemoMap` (`Layer.fresh`), isolating its
 * `ComfyConnection` (WebSocket, `clientId`, `PubSub`), `ComfyHttp`, `Prompts`,
 * `Files`, `Assets`, and `Templates` (`specCache`) while sharing outer platform
 * services (`HttpClient`, `Socket.WebSocketConstructor`, `Reactivity`) and one
 * bounded live preview cache.
 *
 * Provide optional `CircuitBreaker.CircuitBreaker` (via `layerCircuitBreaker`)
 * and `PoolHooks` to the pool layer itself so health probes, snapshots, and
 * downstream consumers (`ComfyPool`, `MultiHost`) share one immutable circuit
 * breaker configuration.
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
  Duration,
  Effect,
  FiberMap,
  HashMap,
  HashSet,
  Layer,
  LayerMap,
  Number as EffectNumber,
  Option,
  Record,
  Ref,
  Result,
  type Scope,
  Semaphore,
  Stream,
  String,
  TxRef,
  TxSubscriptionRef
} from "effect"
import { HttpClient } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import * as ComfyConnection from "../ComfyConnection.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import { allReactivityKeys } from "../ComfyRpcs.ts"
import type * as ComfySchema from "../ComfySchema.ts"
import type { BackendProcedures, ProcedureFn } from "../internal/operations.ts"
import * as Previews from "../internal/previews.ts"
import {
  type BackendCallbacks,
  BackendEntry,
  type BackendHandle,
  type BackendPlatform,
  makeBackendLayer,
  makeBackendLayerFromConnection
} from "./internal/backendHandle.ts"
import { type CircuitBreakerOptions, circuitKey, layerCircuitBreaker } from "./internal/circuit.ts"
import { filterEligibleSnapshots } from "./internal/eligibility.ts"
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
import {
  type BackendRecord,
  byRankLoadAndRotated,
  decodeBackendId,
  finalizeRecord,
  healthTransition,
  initialSnapshot,
  invalidOption,
  makeInitialRecord,
  type RankedSnapshot,
  sameConnection,
  sortedSnapshots,
  type ValidatedEntry,
  validateEntry,
  validateHealthCheckInterval,
  validateIdleTtl,
  validatePositiveFiniteDuration,
  validateUnhealthyThreshold
} from "./internal/poolState.ts"
import { NoAvailableBackend, NoBackendReason, UnknownBackend } from "./PoolError.ts"
import { PoolHooks, runHook } from "./PoolHooks.ts"
import * as PromptDirectory from "./PromptDirectory.ts"
import { type CopyGate, makeGate, type QueueGate } from "./internal/queueGate.ts"
import { BackendHealth, BackendId, type BackendSnapshot, type CircuitState } from "./PoolSchema.ts"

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
  /** Capability / pool labels (e.g. `["a100", "flux"]`). Validated against `PoolSchema.BackendTag`. */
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
    /**
     * Records the node classes advertised by `id` from a full `/object_info`
     * response. With `askedUnder` (since 0.0.4), the `circuitKeyFor(id)` read
     * before asking, the answer is dropped when `id` has come to name another
     * server since.
     */
    readonly reportCapabilities: (
      id: BackendId,
      nodeClasses: ReadonlyArray<string>,
      askedUnder?: string
    ) => Effect.Effect<void>
    /** Fetches `/object_info` from `id` outside the health `CircuitBreaker` and updates its cached capability set. */
    readonly refreshCapabilities: (
      id: BackendId
    ) => Effect.Effect<HashSet.HashSet<string>, UnknownBackend | ComfyRequestError>
    /** Optional `CircuitBreaker` provided when building this pool. */
    readonly circuitBreaker: Effect.Effect<Option.Option<CircuitBreaker.CircuitBreaker>>
    /**
     * The `Reactivity` every backend's connection shares: a write through any
     * client of the pool, each backend's WebSocket as it connects, and a health
     * probe or circuit recovery back to `Healthy` invalidate
     * `ComfyRpcs.ReactivityKeys` in it.
     *
     * @since 0.0.5
     */
    readonly reactivity: Reactivity.Reactivity
    /** Current epoch-qualified `CircuitBreaker` key for `id`. */
    readonly circuitKeyFor: (id: BackendId) => Effect.Effect<string>
    /**
     * Atomically bumps `id`'s circuit breaker epoch, clears `probeFailures`,
     * and returns an open or degraded circuit immediately to `"Closed"`.
     */
    readonly resetCircuit: (id: BackendId) => Effect.Effect<void, UnknownBackend>
    /** Latest cached live preview frame observed from any backend in the pool. */
    readonly preview: (promptId: ComfySchema.PromptId) => Effect.Effect<Option.Option<LivePreview>>
    /**
     * The pool's own in-memory `PromptDirectory`. Its clients
     * (`ComfyPool`, `MultiHost`, `ClusterClient.layerControl`) use it when no
     * `PromptDirectory` is provided, so every client of this pool agrees on
     * where each prompt and upload went, and no two pools share one.
     */
    readonly directory: PromptDirectory.PromptDirectory["Service"]
    /**
     * Holds a call that queues `promptId` while another call through this
     * pool queues it, until `settled` says the prompt has a settled owner or
     * the other call lets go. Gives the effect that lets the next call
     * through; closing the scope does too. This is what keeps two clients of
     * one pool from queueing a prompt id twice.
     */
    readonly queueGate: QueueGate
    /**
     * Holds a call that copies an upload to a backend (keyed by both) while
     * another call through this pool copies it there, until `settled` says
     * the backend holds it or the other call lets go. This is what keeps
     * writes that need the same upload on the same backend from copying it
     * twice, which would rewrite the file under a run already reading it.
     */
    readonly copyGate: CopyGate
  }
>()("effect-comfy/pool/ComfyBackends") {}

/**
 * Options for `DynamicComfyBackends.register`.
 *
 * @since 0.0.4
 * @category models
 */
export interface RegisterOptions {
  /**
   * Whether the backend is draining once registered, as after `drain`: no
   * pooled write goes to it until `undrain`. A new backend registered this
   * way is never routed to before it is checked and warmed up
   * (`PoolLifecycle.join` does both). Left out, a new backend takes work at
   * once and a replaced one keeps whether it was draining.
   */
  readonly draining?: boolean | undefined
}

/**
 * One `register` of a backend. Its effects act on that registration alone:
 * once the id is registered anew, or removed, they leave the pool as it is,
 * so whoever registered a backend cannot undo what someone else did since.
 *
 * @since 0.0.4
 * @category models
 */
export interface Registration {
  /** Puts the backend in rotation; fails with `UnknownBackend` when the registration is gone. */
  readonly undrain: Effect.Effect<void, UnknownBackend>
  /** Removes the backend; does nothing when the registration is gone. */
  readonly deregister: Effect.Effect<void>
}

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
    /**
     * Registers a new backend (or replaces an existing one) and starts its
     * health monitor. With `draining: true` (since 0.0.4) it takes no pooled
     * work until `undrain`. Gives the registration (since 0.0.4).
     */
    readonly register: (id: BackendId, spec: BackendSpec, options?: RegisterOptions) => Effect.Effect<Registration>
    /** Updates an existing backend's spec, invalidating its cached `LayerMap` entry only if connection options changed. */
    readonly update: (id: BackendId, spec: BackendSpec) => Effect.Effect<void, UnknownBackend>
    /** Removes a backend from routing, stops its health monitor, and invalidates its `LayerMap` entry. */
    readonly deregister: (id: BackendId) => Effect.Effect<void, UnknownBackend>
  }
>()("effect-comfy/pool/DynamicComfyBackends") {}

const checkEligibleForReserve = (found: BackendRecord): Effect.Effect<void, NoAvailableBackend> =>
  Effect.asVoid(filterEligibleSnapshots([found.snapshot], { kind: "write" }))

interface HealthChangeOptions {
  /** Whether a backend that is healthy again refreshes every query (`ReactivityKeys`). */
  readonly refreshOnRecovery?: boolean
}

interface UpdateOptions extends HealthChangeOptions {
  /** Changes nothing once the backend's callbacks were bound again. */
  readonly expectedGeneration?: number
  readonly onCommitTx?: (prev: BackendRecord, next: BackendRecord) => Effect.Effect<void>
}

const recoveredToHealthy = (transition: Option.Option<readonly [BackendHealth, BackendHealth]>): boolean =>
  Option.isSome(transition) &&
  BackendHealth.guards.Healthy(transition.value[1]) &&
  (BackendHealth.guards.Degraded(transition.value[0]) || BackendHealth.guards.Unhealthy(transition.value[0]))

const buildPool = Effect.fnUntraced(function* <R>(
  initial: ReadonlyArray<readonly [BackendId, BackendRecord]>,
  makeLayerMap: (
    bindCallbacks: (id: BackendId, eagerConnect: boolean) => Effect.Effect<BackendCallbacks>
  ) => Effect.Effect<LayerMap.LayerMap<BackendId, BackendEntry, UnknownBackend>, never, Scope.Scope | R>,
  previewStore: Previews.PreviewStore["Service"],
  monitorConfig: MonitorConfig,
  unhealthyThreshold: number,
  hooks: Option.Option<PoolHooks["Service"]>,
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  reactivity: Reactivity.Reactivity
) {
  const stateRef = yield* TxSubscriptionRef.make(HashMap.fromIterable(initial))
  const generationsRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  // Pool-wide monotonic floor per BackendId (never cleared on removal) so a
  // reset or re-registered backend never collides with old breaker keys.
  const circuitEpochFloorRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  const capabilitiesRef = yield* TxRef.make(HashMap.empty<BackendId, HashSet.HashSet<string>>())
  const cursorRef = yield* TxRef.make(0)
  const breakerEffect = Effect.succeed(breaker)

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

  // `askedUnder` is the circuit key the classes were asked for under: an
  // answer of a server the id named before is dropped.
  const reportCapabilities = (
    id: BackendId,
    nodeClasses: ReadonlyArray<string>,
    askedUnder?: string
  ): Effect.Effect<void> =>
    Effect.tx(
      Effect.gen(function* () {
        const record = HashMap.get(yield* TxSubscriptionRef.get(stateRef), id)
        if (
          Option.isNone(record) ||
          (askedUnder !== undefined && circuitKey(id, record.value.circuitEpoch) !== askedUnder)
        ) {
          return
        }
        yield* TxRef.update(capabilitiesRef, (map) => HashMap.set(map, id, HashSet.fromIterable(nodeClasses)))
      })
    )

  const refreshAll = Effect.ignoreCause(
    Effect.sync(() => reactivity.invalidateUnsafe(allReactivityKeys)),
    { log: true, message: "A Reactivity listener failed" }
  )

  const notifyHealthChange = (
    id: BackendId,
    transition: Option.Option<readonly [BackendHealth, BackendHealth]>,
    { refreshOnRecovery = false }: HealthChangeOptions = {}
  ): Effect.Effect<void> =>
    Option.isSome(transition)
      ? Effect.andThen(
          refreshOnRecovery && recoveredToHealthy(transition) ? refreshAll : Effect.void,
          runHook(hooks, (service) => service.onBackendHealthChange?.(id, transition.value[0], transition.value[1]))
        )
      : Effect.void

  const updateRecord = (
    id: BackendId,
    mutate: (record: BackendRecord) => BackendRecord,
    { expectedGeneration, onCommitTx, ...change }: UpdateOptions = {}
  ): Effect.Effect<void> =>
    Effect.flatMap(
      Effect.tx(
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
      ),
      (transition) => notifyHealthChange(id, transition, change)
    )

  const updateRecordOrFail = (
    id: BackendId,
    mutateTx: (record: BackendRecord) => Effect.Effect<BackendRecord>,
    change?: HealthChangeOptions
  ): Effect.Effect<void, UnknownBackend> =>
    Effect.flatMap(
      Effect.tx(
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
      ),
      (transition) => notifyHealthChange(id, transition, change)
    )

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
        {
          expectedGeneration: generation,
          // Clear cached capabilities on reconnect so newly installed custom nodes get re-probed.
          onCommitTx: (prev) =>
            ComfyConnection.ConnectionState.guards.Connected(connection) &&
            (ComfyConnection.ConnectionState.guards.Reconnecting(prev.snapshot.connection) ||
              ComfyConnection.ConnectionState.guards.GaveUp(prev.snapshot.connection))
              ? TxRef.update(capabilitiesRef, (caps) => HashMap.remove(caps, id))
              : Effect.void
        }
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
        { expectedGeneration: generation }
      )
    )

  const bindCallbacks = (id: BackendId, eagerConnect: boolean): Effect.Effect<BackendCallbacks> =>
    Effect.map(bumpGeneration(id), (generation) => ({
      onConnectionState: (state) => onConnectionState(id, generation, state),
      onQueueRemaining: (remaining) => onQueueRemaining(id, generation, remaining),
      eagerConnect
    }))

  const onProbeSuccess = (id: BackendId, result: ProbeSuccess, expectedEpoch: number): Effect.Effect<void> =>
    updateRecord(
      id,
      (record) =>
        record.circuitEpoch !== expectedEpoch
          ? record
          : {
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
            },
      { refreshOnRecovery: true }
    )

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
    updateRecord(
      id,
      (record) => {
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
        return { ...record, circuit }
      },
      { refreshOnRecovery: circuit === "Closed" }
    )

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

  const get = Effect.fnUntraced(function* (
    id: BackendId
  ): Effect.fn.Return<BackendHandle, UnknownBackend, Scope.Scope> {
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

  const defaultRankTx = Effect.fnUntraced(function* (
    all: ReadonlyArray<BackendSnapshot>,
    options?: SelectionOptions
  ): Effect.fn.Return<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend> {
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
            const plan = Effect.fnUntraced(function* (
              rank: (
                snapshots: ReadonlyArray<BackendSnapshot>
              ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
            ): Effect.fn.Return<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend> {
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

  const invalidate = Effect.fnUntraced(function* (id: BackendId): Effect.fn.Return<void, UnknownBackend> {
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
    updateRecordOrFail(
      id,
      Effect.fnUntraced(function* (prev) {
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
      }),
      { refreshOnRecovery: true }
    )

  const refreshCapabilities = (
    id: BackendId
  ): Effect.Effect<HashSet.HashSet<string>, UnknownBackend | ComfyRequestError> =>
    Effect.scoped(
      Effect.gen(function* () {
        const key = yield* circuitKeyFor(id)
        const handle = yield* get(id)
        const info = yield* handle.procedures.GetObjectInfo({})
        const classes = Record.keys(info)
        yield* reportCapabilities(id, classes, key)
        return HashSet.fromIterable(classes)
      })
    )

  const monitorHost: MonitorHost = {
    get,
    getBreaker: breakerEffect,
    circuitKeyAndEpoch,
    onProbeSuccess,
    onProbeFailure,
    onCapabilities: (id, nodeClasses, expectedEpoch) =>
      reportCapabilities(id, nodeClasses, circuitKey(id, expectedEpoch)),
    hasCapabilities: (id: BackendId) => Effect.map(TxRef.get(capabilitiesRef), (map) => HashMap.has(map, id))
  }

  const probe = Effect.fnUntraced(function* (id: BackendId): Effect.fn.Return<BackendSnapshot, UnknownBackend> {
    if (!(yield* has(id))) {
      return yield* new UnknownBackend({ backendId: id })
    }
    yield* probeBackend(monitorHost, monitorConfig.healthCheckTimeout, id, monitorConfig.probeCapabilities)
    return yield* snapshot(id)
  })

  const initialIds = Array.map(initial, ([id]) => id)
  if (Option.isSome(breaker)) {
    yield* watchCircuitBreaker(
      initialIds,
      breaker.value,
      (id) => circuitKeyAndEpoch(id),
      (id, state, opts) => onCircuitState(id, state, opts)
    )
  }

  const probeFibers = yield* startMonitor(initialIds, monitorConfig, monitorHost)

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
    circuitBreaker: breakerEffect,
    reactivity,
    circuitKeyFor,
    resetCircuit,
    preview: (promptId) => previewStore.get(promptId),
    directory: Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory),
    queueGate: yield* makeGate<ComfySchema.PromptId>(),
    copyGate: yield* makeGate<string>()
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
  const hooks = yield* Effect.serviceOption(PoolHooks)
  const breaker = yield* Effect.serviceOption(CircuitBreaker.CircuitBreaker)
  const monitorConfig: MonitorConfig = {
    healthCheckInterval,
    healthCheckTimeout,
    jitter: options?.jitter ?? true,
    initialProbe: options?.initialProbe ?? false,
    eagerIds,
    probeCapabilities: options?.probeCapabilities ?? false
  }
  return { previewStore, hooks, breaker, unhealthyThreshold, monitorConfig }
})

const backendEntryLayerFor = (
  specs: HashMap.HashMap<BackendId, ValidatedEntry<BackendSpec>>,
  id: BackendId,
  previewStore: Previews.PreviewStore["Service"],
  backendPlatform: Layer.Layer<BackendPlatform>,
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
    validated: ReadonlyArray<ValidatedEntry<BackendSpec>>,
    previewStore: Previews.PreviewStore["Service"],
    backendPlatform: Layer.Layer<BackendPlatform>,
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
  const { breaker, hooks, monitorConfig, previewStore, unhealthyThreshold } = yield* resolvePoolSetup(
    options,
    eagerIds,
    true
  )
  // Pin the platform services provided to the pool inside each backend layer so
  // `RcMap.get`'s caller-context merge cannot overwrite the pool's `HttpClient`,
  // `WebSocketConstructor` or `Reactivity` with a caller's own.
  const httpClient = yield* HttpClient.HttpClient
  const webSocketConstructor = yield* Socket.WebSocketConstructor
  const reactivity = yield* Reactivity.Reactivity
  const backendPlatform = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor),
    Layer.succeed(Reactivity.Reactivity, reactivity)
  )
  const pool = yield* buildPool(
    Array.map(validated, (item) => [item.id, item.record] as const),
    (bindCallbacks) => buildLayerMap(validated, previewStore, backendPlatform, idleTimeToLive, bindCallbacks),
    previewStore,
    monitorConfig,
    unhealthyThreshold,
    hooks,
    breaker,
    reactivity
  )
  return { pool, validated, monitorConfig }
})

/**
 * `layer`, over the `Reactivity` it is given: for a program, or a test, that
 * has one of its own.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerWithoutReactivity = (
  backends: Readonly<Record<string, BackendSpec>>,
  options?: PoolOptions
): Layer.Layer<ComfyBackends, never, HttpClient.HttpClient | Socket.WebSocketConstructor | Reactivity.Reactivity> =>
  Layer.effect(
    ComfyBackends,
    Effect.gen(function* () {
      const entries = Record.toEntries(backends)
      if (!Array.isReadonlyArrayNonEmpty(entries)) {
        return yield* invalidOption("backends", backends, "at least one named ComfyUI backend")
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
 * Static pool of named ComfyUI backends.
 *
 * Reads optional `PoolHooks` and `CircuitBreaker.CircuitBreaker` from context
 * via `Effect.serviceOption` when provided. Invalidates in Effect's
 * `Reactivity.layer`: merge that layer into the program to read or listen to
 * the same one.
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
  layerWithoutReactivity(backends, options).pipe(Layer.provide(Reactivity.layer))

/**
 * `layerDynamic`, over the `Reactivity` it is given: for a program, or a test,
 * that has one of its own.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerDynamicWithoutReactivity = (
  initial: Readonly<Record<string, BackendSpec>> = {},
  options?: PoolOptions
): Layer.Layer<
  ComfyBackends | DynamicComfyBackends,
  never,
  HttpClient.HttpClient | Socket.WebSocketConstructor | Reactivity.Reactivity
> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const specsRef = yield* Ref.make(HashMap.empty<BackendId, ValidatedEntry<BackendSpec>>())
      const mutationLock = yield* Semaphore.make(1)
      // A change to the pool's members is several steps, and stopping between
      // two would leave the spec, the record and the monitor at odds.
      const mutate = <A, E>(change: Effect.Effect<A, E>): Effect.Effect<A, E> =>
        mutationLock.withPermits(1)(Effect.uninterruptible(change))
      const registrations = yield* Ref.make(HashMap.empty<BackendId, number>())
      const lastRegistration = yield* Ref.make(0)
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

      const applyRegistrationLocked = Effect.fnUntraced(function* (
        id: BackendId,
        spec: BackendSpec,
        prevSpec: Option.Option<ValidatedEntry<BackendSpec>>,
        draining: boolean | undefined
      ) {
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
              const nextRecord = finalizeRecord(
                { ...entry.record, circuitEpoch: floor, draining: draining ?? false },
                pool.unhealthyThreshold
              )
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
                  draining: draining ?? old.draining,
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
            // Health changes only when `draining` does.
            const { maxQueueDepth: _prevDepth, ...restSnapshot } = old.snapshot
            const nextRecord = finalizeRecord(
              {
                ...old,
                draining: draining ?? old.draining,
                snapshot: {
                  ...restSnapshot,
                  weight: entry.weight,
                  tags: entry.tags,
                  ...(entry.maxQueueDepth === undefined ? {} : { maxQueueDepth: entry.maxQueueDepth })
                }
              },
              pool.unhealthyThreshold
            )
            yield* TxSubscriptionRef.set(pool.stateRef, HashMap.set(map, id, nextRecord))
            return healthTransition(old.snapshot.health, nextRecord.snapshot.health)
          })
        )

        yield* pool.notifyHealthChange(id, transition)

        if (connectionChanged) {
          yield* pool.layerMap.invalidate(id)
        }
        if (connectionChanged || eagerChanged) {
          yield* startBackendMonitor(pool.probeFibers, id, entry.eagerConnect, monitorConfig, pool.monitorHost)
        }
      })

      const deregisterLocked = Effect.fnUntraced(function* (id: BackendId): Effect.fn.Return<void, UnknownBackend> {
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
        yield* Ref.update(registrations, (map) => HashMap.remove(map, id))
        yield* Ref.update(specsRef, (map) => HashMap.remove(map, id))
        yield* FiberMap.remove(pool.probeFibers, id)
        return yield* pool.layerMap.invalidate(id)
      })

      const registrationOf = (id: BackendId, own: number): Registration => {
        const isCurrent = Effect.map(Ref.get(registrations), (map) =>
          Option.exists(HashMap.get(map, id), (current) => current === own)
        )
        return {
          undrain: mutate(
            Effect.flatMap(isCurrent, (current) =>
              current ? pool.service.undrain(id) : Effect.fail(new UnknownBackend({ backendId: id }))
            )
          ),
          deregister: mutate(
            Effect.flatMap(isCurrent, (current) =>
              current ? Effect.catchTag(deregisterLocked(id), "UnknownBackend", () => Effect.void) : Effect.void
            )
          )
        }
      }

      const dynamic = DynamicComfyBackends.of({
        register: (id, spec, registering) =>
          mutate(
            Effect.gen(function* () {
              const prevSpec = HashMap.get(yield* Ref.get(specsRef), id)
              yield* applyRegistrationLocked(id, spec, prevSpec, registering?.draining)
              const own = yield* Ref.updateAndGet(lastRegistration, (count) => EffectNumber.increment(count))
              yield* Ref.update(registrations, (map) => HashMap.set(map, id, own))
              return registrationOf(id, own)
            })
          ),

        update: (id, spec) =>
          mutate(
            Effect.gen(function* () {
              const prevSpec = HashMap.get(yield* Ref.get(specsRef), id)
              if (Option.isNone(prevSpec)) {
                return yield* new UnknownBackend({ backendId: id })
              }
              return yield* applyRegistrationLocked(id, spec, prevSpec, undefined)
            })
          ),

        deregister: (id) => mutate(deregisterLocked(id))
      })

      return Context.make(ComfyBackends, pool.service).pipe(Context.add(DynamicComfyBackends, dynamic))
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
  layerDynamicWithoutReactivity(initial, options).pipe(Layer.provide(Reactivity.layer))

/**
 * Adapts a single `ComfyConnection` into a one-backend `ComfyBackends` pool so
 * `ComfyPool` or `MultiHost` can run over a single ComfyUI server with the
 * same semantics as a direct connection.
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
        return yield* invalidOption("id", rawId, "a valid BackendId")
      }
      const id = decodedId.value
      const { breaker, hooks, monitorConfig, previewStore, unhealthyThreshold } = yield* resolvePoolSetup(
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
        breaker,
        connection.reactivity
      )
      return pool.service
    })
  )

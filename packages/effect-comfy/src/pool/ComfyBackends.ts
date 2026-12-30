/**
 * Manages a pool of isolated ComfyUI backends backed by `LayerMap`, `Layer.fresh`,
 * `FiberMap` monitors, and STM (`TxSubscriptionRef` + `TxRef`).
 *
 * Each backend gets its own `MemoMap` (`Layer.fresh`), isolating its
 * `ComfyConnection` (WebSocket, `clientId`, `PubSub`), `ComfyHttp`, `Prompts`,
 * `Files`, `Assets`, `NodeClasses` (which keeps some) and `Templates` while
 * sharing outer platform services (`HttpClient`, `Socket.WebSocketConstructor`,
 * `Reactivity`) and one bounded live preview cache.
 *
 * Its `circuitBreaker` and `promptDirectory` are options of the pool, so that
 * its health probes and snapshots go by the same ones as its clients
 * (`ComfyPool`, `MultiHost`, `ClusterControl`). `PoolHooks.layer` attaches
 * callbacks to it.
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
  Cache,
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
  type Scope,
  Semaphore,
  Stream,
  String,
  TxRef,
  TxSubscriptionRef
} from "effect"
import { HttpClient } from "effect/http"
import type { CircuitBreaker } from "effect/persistence"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import * as ComfyConnection from "../ComfyConnection.ts"
import * as CheckOption from "../internal/checkOption.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import { allReactivityKeys } from "../ComfyRpcs.ts"
import type * as ComfySchema from "../ComfySchema.ts"
import { makeGate } from "../internal/gate.ts"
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
import { type CircuitBreakerOptions, circuitKey, makeCircuitBreaker } from "./internal/circuit.ts"
import * as Calls from "./internal/calls.ts"
import { eligibleAmong } from "./internal/eligibility.ts"
import { poolDirectory } from "./internal/fileHolders.ts"
import { makeAttached, runHook } from "./internal/hooks.ts"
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
  type HealthRules,
  healthTransition,
  makeInitialRecord,
  type RankedSnapshot,
  sameConnection,
  sortedSnapshots,
  type ValidatedEntry,
  validateEntry,
  validateHealthCheckInterval,
  validateIdleTtl,
  withCalls
} from "./internal/poolState.ts"
import { type NoAvailableBackend, UnknownBackend } from "./PoolError.ts"
import * as PromptDirectory from "./PromptDirectory.ts"
import type { BackendInternals } from "./internal/backendInternals.ts"
import { BackendHealth, BackendId, type BackendSnapshot, type CircuitState } from "./PoolSchema.ts"

export type { BackendHandle, BackendProcedures, CircuitBreakerOptions, ProcedureFn }
export { circuitKey }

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
  /**
   * Refuses pooled runs while the backend has this much to do: the prompts in
   * its queue, whoever sent them, and the pooled calls whose prompt is not in it
   * yet. Must be a positive integer.
   */
  readonly maxQueueDepth?: number | undefined
  /** Whether to eagerly connect this backend's WebSocket and probe it on startup. Default: `false`. */
  readonly eagerConnect?: boolean | undefined
}

/**
 * Pool-wide options for `ComfyBackends.layer`. `E` and `R` are those of its
 * `promptDirectory`.
 *
 * @since 0.0.3
 * @category models
 */
export interface PoolOptions<E = never, R = never> {
  /**
   * How long an idle backend layer stays cached before closing. Defaults to
   * `Duration.infinity` so finishing a call never tears down the WebSocket or
   * the node classes it keeps.
   */
  readonly idleTimeToLive?: Duration.Input | undefined
  /**
   * Interval between periodic HTTP reconciliation probes (`GET /api/queue` and
   * `GET /api/system_stats`). Set to `false` to disable periodic HTTP polling.
   * Default: `"15 seconds"` in `layer` (`false` in `layerFromConnection`).
   */
  readonly healthCheckInterval?: Duration.Input | false | undefined
  /**
   * Timeout for each health probe request (`GET /api/queue` + `GET /api/system_stats`),
   * and for the one read of each queue that the first prompt with an id waits for.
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
   * Whether to probe each backend as it joins the pool, rather than one
   * `healthCheckInterval` later. Until then a backend's health is `Unknown`,
   * and every one known to be healthy is given work before it. Backends with
   * `eagerConnect: true` are always probed so. Default: `true` in `layer`
   * (`false` in `layerFromConnection`).
   */
  readonly initialProbe?: boolean | undefined
  /**
   * Whether health probes should also fetch `/object_info` once per backend to
   * populate `capabilities` for `ComfyRouter.capabilityFilter`.
   * Default: `false`.
   */
  readonly probeCapabilities?: boolean | undefined
  /**
   * Stops calling a backend that keeps failing, for a while: `{}` for one with
   * the defaults. Left out, there is none.
   *
   * It keeps its circuits in memory, or in the `CircuitBreakerStore`
   * (`effect/persistence`) provided around the pool, which several pools of
   * the same backends can share.
   *
   * @since 0.0.13
   */
  readonly circuitBreaker?: CircuitBreakerOptions | undefined
  /**
   * Makes the pool's record of which backend has which prompt and file.
   *
   * It is kept in memory (`PromptDirectory.memory()`), or, with
   * `PromptDirectory.keyValueStore()`, in the `KeyValueStore`
   * (`effect/persistence`) provided around the pool too, and then outlives a
   * restart. A program without that store doesn't compile.
   *
   * @since 0.0.13
   */
  readonly promptDirectory?: Effect.Effect<PromptDirectory.PromptDirectory, E, R> | undefined
}

/**
 * Options for `ComfyBackends.layerFromConnection`.
 *
 * @since 0.0.3
 * @category models
 */
export interface ConnectionPoolOptions<E = never, R = never> extends Omit<PoolOptions<E, R>, "idleTimeToLive"> {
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
    /** Cached node class capabilities per backend (populated by `refreshCapabilities`, `probeCapabilities`, or full `GetObjectInfo`). */
    readonly capabilities: Effect.Effect<HashMap.HashMap<BackendId, HashSet.HashSet<string>>>
    /** Fetches `/object_info` from `id` outside the health `CircuitBreaker` and updates its cached capability set. */
    readonly refreshCapabilities: (
      id: BackendId
    ) => Effect.Effect<HashSet.HashSet<string>, UnknownBackend | ComfyRequestError>
    /**
     * The `Reactivity` every backend's connection shares: a write through any
     * client of the pool, each backend's WebSocket as it connects, and a health
     * probe or circuit recovery back to `Healthy` invalidate
     * `ComfyRpcs.ReactivityKeys` in it.
     *
     * @since 0.0.5
     */
    readonly reactivity: Reactivity.Reactivity
    /**
     * Atomically bumps `id`'s circuit breaker epoch, clears `probeFailures`,
     * and returns an open or degraded circuit immediately to `"Closed"`.
     */
    readonly resetCircuit: (id: BackendId) => Effect.Effect<void, UnknownBackend>
    /** Latest cached live preview frame observed from any backend in the pool. */
    readonly preview: (promptId: ComfySchema.PromptId) => Effect.Effect<Option.Option<LivePreview>>
    /**
     * What this library's own clients of the pool share, which the layers of
     * this module fill in. A stand-in for a test of a router has none. A pool
     * with some members changed is a copy of all of them
     * (`{ ...backends, drain }`): without this one, a client of it dies as it
     * starts.
     *
     * @internal
     */
    readonly "~effect-comfy/pool/ComfyBackends"?: BackendInternals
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
  /**
   * Removes the backend if it is still draining, and gives whether it did: not
   * one that `undrain` put back, nor one whose registration is gone.
   *
   * @since 0.0.12
   */
  readonly deregisterDrained: Effect.Effect<boolean>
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
     * work until `undrain`. Gives the registration (since 0.0.4). A machine
     * without the disk of the one before it wants a new `id` (`PoolLifecycle.join`).
     */
    readonly register: (id: BackendId, spec: BackendSpec, options?: RegisterOptions) => Effect.Effect<Registration>
    /**
     * The registration a backend has now, which `register` gave or, for one the
     * pool started with, none did.
     *
     * @since 0.0.12
     */
    readonly registration: (id: BackendId) => Effect.Effect<Registration, UnknownBackend>
    /** Updates an existing backend's spec, invalidating its cached `LayerMap` entry only if connection options changed. */
    readonly update: (id: BackendId, spec: BackendSpec) => Effect.Effect<void, UnknownBackend>
    /** Removes a backend from routing, stops its health monitor, and invalidates its `LayerMap` entry. */
    readonly deregister: (id: BackendId) => Effect.Effect<void, UnknownBackend>
  }
>()("effect-comfy/pool/DynamicComfyBackends") {}

// The age at which the record of a prompt that is still in a queue is written again.
const recordAge = Duration.minutes(5)

const isConnecting = ComfyConnection.ConnectionState.isAnyOf(["Connecting", "Reconnecting"])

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

// Runs `read` once for each server, for all that wait for it.
const oncePerServer = (read: (id: BackendId) => Effect.Effect<void>) =>
  Cache.make({
    capacity: Number.POSITIVE_INFINITY,
    lookup: ({ id }: { readonly id: BackendId; readonly server: Option.Option<number> }) => read(id)
  })

const buildPool = Effect.fnUntraced(function* <R>(
  initial: ReadonlyArray<readonly [BackendId, BackendRecord]>,
  makeLayerMap: (
    bindCallbacks: (id: BackendId, eagerConnect: boolean) => Effect.Effect<BackendCallbacks>
  ) => Effect.Effect<LayerMap.LayerMap<BackendId, BackendEntry, UnknownBackend>, never, Scope.Scope | R>,
  { breaker, healthRules, monitorConfig, previewStore, promptDirectory }: PoolSetup,
  reactivity: Reactivity.Reactivity
) {
  const stateRef = yield* TxSubscriptionRef.make(HashMap.fromIterable(initial))
  const serverOf = (id: BackendId) =>
    Effect.map(TxSubscriptionRef.get(stateRef), (records) =>
      Option.map(HashMap.get(records, id), ({ server }) => server)
    )
  const directory = yield* poolDirectory(promptDirectory, (id) => serverOf(id))
  const generationsRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  // Pool-wide monotonic floor per BackendId (never cleared on removal) so a
  // reset or re-registered backend never collides with old breaker keys.
  const circuitEpochFloorRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  const capabilitiesRef = yield* TxRef.make(HashMap.empty<BackendId, HashSet.HashSet<string>>())
  const cursorRef = yield* TxRef.make(0)
  const attachedHooks = yield* makeAttached
  // Of a backend whose calls the breaker has yet to count.
  const newCircuit: CircuitState | undefined = Option.isSome(breaker) ? "Closed" : undefined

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

  const servers = Stream.changes(
    Stream.map(TxSubscriptionRef.changesStream(stateRef), (records) => HashMap.map(records, ({ server }) => server))
  )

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
          Effect.flatMap(Ref.get(attachedHooks), (told) =>
            // One that interrupts itself would end the watch on the backends that it runs in.
            Effect.ignoreCause(
              runHook(told, (hooks) =>
                hooks.onBackendHealthChange?.({ backendId: id, from: transition.value[0], to: transition.value[1] })
              )
            )
          )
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
          const nextRecord = finalizeRecord(nextRaw, healthRules)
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
          const nextRecord = finalizeRecord(nextRaw, healthRules)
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
            gaveUp:
              ComfyConnection.ConnectionState.guards.GaveUp(connection) || (record.gaveUp && isConnecting(connection)),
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
            (prev.gaveUp || ComfyConnection.ConnectionState.guards.Reconnecting(prev.snapshot.connection))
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

  const entryOf = Effect.fnUntraced(function* (
    id: BackendId
  ): Effect.fn.Return<BackendEntry["Service"], UnknownBackend, Scope.Scope> {
    if (!(yield* has(id))) {
      return yield* new UnknownBackend({ backendId: id })
    }
    return Context.get(yield* layerMap.contextEffect(id), BackendEntry)
  })

  const get = (id: BackendId): Effect.Effect<BackendHandle, UnknownBackend, Scope.Scope> => entryOf(id)

  const followQueue = (id: BackendId): Effect.Effect<void> =>
    Effect.scoped(Effect.flatMap(entryOf(id), (entry) => entry.followQueue)).pipe(
      Effect.catch((error) => Effect.logDebug("Could not open a backend's WebSocket to follow its queue", error)),
      Effect.annotateLogs({ backend: id })
    )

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

  const startCall = yield* Calls.make(stateRef)

  const reserve = (id: BackendId): Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope> =>
    Effect.flatMap(startCall, (call) => call.reserve(id))

  const defaultRankTx = Effect.fnUntraced(function* (
    all: ReadonlyArray<BackendSnapshot>,
    options?: SelectionOptions
  ): Effect.fn.Return<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend> {
    const withCapacity = yield* Effect.fromResult(
      eligibleAmong(all, { kind: "write", requiredTags: options?.requiredTags })
    )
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

  const poolScope = yield* Effect.scope
  const countQueued = (id: BackendId): Effect.Effect<void> =>
    Effect.asVoid(
      Effect.forkIn(
        Effect.scoped(Effect.flatMap(startCall, (call) => Effect.andThen(call.hold(id), followQueue(id)))),
        poolScope,
        { startImmediately: true }
      )
    )

  const acquireEligible = (options?: SelectionOptions): Effect.Effect<BackendId, NoAvailableBackend, Scope.Scope> =>
    Effect.flatMap(startCall, (call) =>
      Effect.map(
        call.reserveRanked((plan) => plan((all) => defaultRankTx(all, options))),
        ([first]) => first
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
          circuit: newCircuit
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

  // A pool that starts anew learns here which backend has a prompt sent before. A record says so for a while after
  // the prompt has left the queue, so one that ages is written again, though not each time: the directory may keep
  // its records on disk.
  const notePrompts = (id: BackendId, promptIds: ReadonlyArray<ComfySchema.PromptId>, observedAt: DateTime.Utc) =>
    Effect.forEach(
      promptIds,
      Effect.fnUntraced(function* (promptId) {
        const known = Option.exists(
          yield* directory.get(promptId),
          ({ backendId, recordedAt, uncertain }) =>
            backendId === id && !uncertain && Duration.isLessThan(DateTime.distance(recordedAt, observedAt), recordAge)
        )
        if (!known) {
          yield* directory.set(promptId, { backendId: id, uncertain: false, recordedAt: observedAt })
        }
      }),
      { discard: true }
    ).pipe(
      // A directory of the program's own may break or hang. The checks go on.
      Effect.timeout(monitorConfig.healthCheckTimeout),
      Effect.ignoreCause({ log: true, message: "Could not note which prompts a backend has" })
    )

  // Reads the queue of each server once, for all the calls that wait for it. It is no health check: a pool without
  // those would never make up for one that failed. A server that doesn't answer isn't asked again.
  const queueReads = yield* oncePerServer((id) =>
    Effect.scoped(Effect.flatMap(get(id), ({ procedures }) => procedures.GetQueue(undefined))).pipe(
      Effect.timeout(monitorConfig.healthCheckTimeout),
      Effect.zip(DateTime.now),
      Effect.flatMap(([{ pending, running }, now]) =>
        notePrompts(
          id,
          Array.map([...running, ...pending], ({ promptId }) => promptId),
          now
        )
      ),
      Effect.ignore,
      Effect.withTracerEnabled(false)
    )
  )

  const monitorHost: MonitorHost = {
    get,
    breaker,
    circuitKeyAndEpoch,
    onProbeSuccess: Effect.fnUntraced(function* (id, result, expectedEpoch) {
      yield* onProbeSuccess(id, result, expectedEpoch)
      const record = HashMap.get(yield* TxSubscriptionRef.get(stateRef), id)
      if (Option.isNone(record) || record.value.circuitEpoch !== expectedEpoch) {
        return
      }
      yield* notePrompts(id, result.promptIds, result.observedAt)
      // A WebSocket that gave up leaves the backend unhealthy, so no call would
      // open it again though ComfyUI answers.
      if (record.value.gaveUp) {
        yield* followQueue(id)
      }
    }),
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
    drain,
    undrain,
    invalidate,
    probe,
    capabilities: TxRef.get(capabilitiesRef),
    refreshCapabilities,
    reactivity,
    resetCircuit,
    preview: (promptId) => previewStore.get(promptId),
    "~effect-comfy/pool/ComfyBackends": {
      hooks: attachedHooks,
      observers: yield* Layer.makeMemoMap,
      startCall,
      countQueued,
      servers,
      reportQueue,
      reportCapabilities,
      breaker,
      circuitKeyFor,
      directory,
      queueRead: (id) => Effect.flatMap(serverOf(id), (server) => Cache.get(queueReads, { id, server })),
      readTemplate: (id, source) => Effect.scoped(Effect.flatMap(entryOf(id), (entry) => entry.readTemplate(source))),
      queueGate: yield* makeGate<ComfySchema.PromptId>(),
      copyGate: yield* makeGate<string>()
    }
  })

  return {
    service,
    stateRef,
    capabilitiesRef,
    circuitEpochFloorRef,
    newCircuit,
    bumpGenerationTx,
    notifyHealthChange,
    probeFibers,
    layerMap,
    monitorHost,
    healthRules
  }
})

// What a pool's options and the services it finds settle.
interface PoolSetup {
  readonly previewStore: Previews.PreviewStore["Service"]
  readonly monitorConfig: MonitorConfig
  readonly healthRules: HealthRules
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly promptDirectory: PromptDirectory.PromptDirectory
}

const resolvePoolSetup = Effect.fnUntraced(function* <E, R>(
  options: Omit<PoolOptions<E, R>, "idleTimeToLive"> | undefined,
  eagerIds: HashSet.HashSet<BackendId>,
  defaultHealthCheckEnabled: boolean
) {
  const healthCheckInterval = yield* validateHealthCheckInterval(
    options?.healthCheckInterval,
    defaultHealthCheckEnabled
  )
  const healthCheckTimeout = yield* CheckOption.positiveDuration(
    "healthCheckTimeout",
    options?.healthCheckTimeout ?? Duration.seconds(5)
  )
  const unhealthyThreshold = yield* CheckOption.positiveInteger("unhealthyThreshold", options?.unhealthyThreshold ?? 2)
  const existingPreviews = yield* Effect.serviceOption(Previews.PreviewStore)
  const previewStore = Option.isSome(existingPreviews) ? existingPreviews.value : yield* Previews.make()
  const breaker = yield* Effect.transposeOption(
    Option.map(Option.fromUndefinedOr(options?.circuitBreaker), (settings) => makeCircuitBreaker(settings))
  )
  const promptDirectory = yield* options?.promptDirectory ?? PromptDirectory.memory()
  const monitorConfig: MonitorConfig = {
    healthCheckInterval,
    healthCheckTimeout,
    jitter: options?.jitter ?? true,
    initialProbe: options?.initialProbe ?? defaultHealthCheckEnabled,
    eagerIds,
    probeCapabilities: options?.probeCapabilities ?? false
  }
  const healthRules = { unhealthyThreshold, isChecked: healthCheckInterval !== false }
  return { previewStore, breaker, promptDirectory, healthRules, monitorConfig }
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

const makeManagedPool = Effect.fnUntraced(function* <E, R>(
  entries: ReadonlyArray<readonly [string, BackendSpec]>,
  options: PoolOptions<E, R> | undefined,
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
  const setup = yield* resolvePoolSetup(options, eagerIds, true)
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
    (bindCallbacks) => buildLayerMap(validated, setup.previewStore, backendPlatform, idleTimeToLive, bindCallbacks),
    setup,
    reactivity
  )
  return { pool, validated, monitorConfig: setup.monitorConfig }
})

/**
 * `layer`, over the `Reactivity` it is given: for a program, or a test, that
 * has one of its own.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerWithoutReactivity = <E = never, R = never>(
  backends: Readonly<Record<string, BackendSpec>>,
  options?: PoolOptions<E, R>
): Layer.Layer<
  ComfyBackends,
  E,
  HttpClient.HttpClient | Socket.WebSocketConstructor | Reactivity.Reactivity | Exclude<R, Scope.Scope>
> =>
  Layer.effect(
    ComfyBackends,
    Effect.gen(function* () {
      const entries = Record.toEntries(backends)
      if (!Array.isReadonlyArrayNonEmpty(entries)) {
        return yield* CheckOption.invalid("backends", backends, "at least one named ComfyUI backend")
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
 * Invalidates in Effect's `Reactivity.layer`: merge that layer into the
 * program to read or listen to the same one.
 *
 * Dies with `ComfyConnection.InvalidOption` when `backends` is empty, any key
 * is not a valid `BackendId`, any `weight` is not finite and positive, any
 * `maxQueueDepth` is not a positive integer, any tag is not a valid
 * `BackendTag`, or any pool timing/threshold option is invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layer = <E = never, R = never>(
  backends: Readonly<Record<string, BackendSpec>>,
  options?: PoolOptions<E, R>
): Layer.Layer<ComfyBackends, E, HttpClient.HttpClient | Socket.WebSocketConstructor | Exclude<R, Scope.Scope>> =>
  layerWithoutReactivity(backends, options).pipe(Layer.provide(Reactivity.layer))

/**
 * `layerDynamic`, over the `Reactivity` it is given: for a program, or a test,
 * that has one of its own.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerDynamicWithoutReactivity = <E = never, R = never>(
  initial: Readonly<Record<string, BackendSpec>> = {},
  options?: PoolOptions<E, R>
): Layer.Layer<
  ComfyBackends | DynamicComfyBackends,
  E,
  HttpClient.HttpClient | Socket.WebSocketConstructor | Reactivity.Reactivity | Exclude<R, Scope.Scope>
> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const specsRef = yield* Ref.make(HashMap.empty<BackendId, ValidatedEntry<BackendSpec>>())
      const mutationLock = yield* Semaphore.make(1)
      // A change to the pool's members is several steps, and stopping between
      // two would leave the spec, the record and the monitor at odds.
      const mutate = <A, E2>(change: Effect.Effect<A, E2>): Effect.Effect<A, E2> =>
        mutationLock.withPermits(1)(Effect.uninterruptible(change))
      // Numbers for registrations and servers; the initial ones have 0.
      const lastNumber = yield* Ref.make(0)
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
        registering?: RegisterOptions
      ) {
        const entry = yield* validateEntry(id, spec)
        const connectionChanged =
          Option.isNone(prevSpec) || !sameConnection(prevSpec.value.spec.connection, spec.connection)
        const eagerChanged = Option.isNone(prevSpec) || prevSpec.value.eagerConnect !== entry.eagerConnect

        yield* Ref.update(specsRef, (map) => HashMap.set(map, id, entry))
        const number = yield* Ref.updateAndGet(lastNumber, (count) => EffectNumber.increment(count))
        const draining = registering?.draining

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
                {
                  ...entry.record,
                  registration: number,
                  server: number,
                  circuit: pool.newCircuit,
                  circuitEpoch: floor,
                  draining: draining ?? false
                },
                pool.healthRules
              )
              yield* TxSubscriptionRef.set(pool.stateRef, HashMap.set(map, id, nextRecord))
              return Option.none<readonly [BackendHealth, BackendHealth]>()
            }

            const old = prev.value
            const registration = registering === undefined ? old.registration : number
            if (connectionChanged) {
              // The calls in progress on the server the id named before still hold it.
              const nextEpoch = Math.max(old.circuitEpoch, floor) + 1
              yield* TxRef.set(pool.circuitEpochFloorRef, HashMap.set(floors, id, nextEpoch))
              yield* pool.bumpGenerationTx(id)
              yield* TxRef.update(pool.capabilitiesRef, (caps) => HashMap.remove(caps, id))
              const nextRecord = finalizeRecord(
                withCalls(
                  {
                    ...entry.record,
                    registration,
                    server: number,
                    circuit: pool.newCircuit,
                    circuitEpoch: nextEpoch,
                    draining: draining ?? old.draining
                  },
                  old.calls
                ),
                pool.healthRules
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
                registration,
                draining: draining ?? old.draining,
                snapshot: {
                  ...restSnapshot,
                  weight: entry.weight,
                  tags: entry.tags,
                  ...(entry.maxQueueDepth === undefined ? {} : { maxQueueDepth: entry.maxQueueDepth })
                }
              },
              pool.healthRules
            )
            yield* TxSubscriptionRef.set(pool.stateRef, HashMap.set(map, id, nextRecord))
            return healthTransition(old.snapshot.health, nextRecord.snapshot.health)
          })
        )

        if (connectionChanged) {
          yield* pool.layerMap.invalidate(id)
        }
        // A hook may take its time, or call the backend.
        yield* pool.notifyHealthChange(id, transition)
        if (connectionChanged || eagerChanged) {
          yield* startBackendMonitor(pool.probeFibers, id, entry.eagerConnect, monitorConfig, pool.monitorHost)
        }
        return number
      })

      const recordOf = (id: BackendId) =>
        Effect.map(TxSubscriptionRef.get(pool.stateRef), (records) => HashMap.get(records, id))

      // Removes a backend if its record is as `holds` says, and gives whether it did.
      const removeIf = Effect.fnUntraced(function* (id: BackendId, holds: (record: BackendRecord) => boolean) {
        const isRemoved = yield* Effect.tx(
          Effect.gen(function* () {
            const found = Option.filter(yield* recordOf(id), (record) => holds(record))
            if (Option.isNone(found)) {
              return false
            }
            const floors = yield* TxRef.get(pool.circuitEpochFloorRef)
            const floor = Option.getOrElse(HashMap.get(floors, id), () => 0)
            const nextFloor = Math.max(found.value.circuitEpoch, floor) + 1
            yield* TxRef.set(pool.circuitEpochFloorRef, HashMap.set(floors, id, nextFloor))
            yield* pool.bumpGenerationTx(id)
            yield* TxRef.update(pool.capabilitiesRef, (caps) => HashMap.remove(caps, id))
            yield* TxSubscriptionRef.update(pool.stateRef, (records) => HashMap.remove(records, id))
            return true
          })
        )
        if (isRemoved) {
          yield* Ref.update(specsRef, (map) => HashMap.remove(map, id))
          yield* FiberMap.remove(pool.probeFibers, id)
          yield* pool.layerMap.invalidate(id)
        }
        return isRemoved
      })

      const registrationOf = (id: BackendId, own: number): Registration => ({
        undrain: mutate(
          Effect.flatMap(recordOf(id), (record) =>
            Option.exists(record, ({ registration }) => registration === own)
              ? pool.service.undrain(id)
              : Effect.fail(new UnknownBackend({ backendId: id }))
          )
        ),
        deregister: Effect.asVoid(mutate(removeIf(id, ({ registration }) => registration === own))),
        deregisterDrained: mutate(removeIf(id, ({ draining, registration }) => draining && registration === own))
      })

      const dynamic = DynamicComfyBackends.of({
        register: (id, spec, registering) =>
          mutate(
            Effect.gen(function* () {
              const prevSpec = HashMap.get(yield* Ref.get(specsRef), id)
              return registrationOf(id, yield* applyRegistrationLocked(id, spec, prevSpec, registering ?? {}))
            })
          ),

        registration: (id) =>
          Effect.flatMap(recordOf(id), (record) =>
            Option.match(record, {
              onNone: () => Effect.fail(new UnknownBackend({ backendId: id })),
              onSome: ({ registration }) => Effect.succeed(registrationOf(id, registration))
            })
          ),

        update: (id, spec) =>
          mutate(
            Effect.gen(function* () {
              const prevSpec = HashMap.get(yield* Ref.get(specsRef), id)
              if (Option.isNone(prevSpec)) {
                return yield* new UnknownBackend({ backendId: id })
              }
              yield* applyRegistrationLocked(id, spec, prevSpec)
              return undefined
            })
          ),

        deregister: (id) =>
          Effect.flatMap(mutate(removeIf(id, () => true)), (isRemoved) =>
            isRemoved ? Effect.void : Effect.fail(new UnknownBackend({ backendId: id }))
          )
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
export const layerDynamic = <E = never, R = never>(
  initial: Readonly<Record<string, BackendSpec>> = {},
  options?: PoolOptions<E, R>
): Layer.Layer<
  ComfyBackends | DynamicComfyBackends,
  E,
  HttpClient.HttpClient | Socket.WebSocketConstructor | Exclude<R, Scope.Scope>
> => layerDynamicWithoutReactivity(initial, options).pipe(Layer.provide(Reactivity.layer))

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
export const layerFromConnection = <E = never, R = never>(
  options?: ConnectionPoolOptions<E, R>
): Layer.Layer<ComfyBackends, E, ComfyConnection.ComfyConnection | Exclude<R, Scope.Scope>> =>
  Layer.effect(
    ComfyBackends,
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const rawId = options?.id ?? defaultBackendId
      const decodedId = decodeBackendId(rawId)
      if (Option.isNone(decodedId)) {
        return yield* CheckOption.invalid("id", rawId, "a valid BackendId")
      }
      const id = decodedId.value
      const setup = yield* resolvePoolSetup(options, HashSet.empty(), false)
      const record = makeInitialRecord(id, 1, [], undefined)
      const pool = yield* buildPool(
        [[id, record]],
        (bindCallbacks) =>
          LayerMap.make(
            (key: BackendId) =>
              key === id
                ? makeBackendLayerFromConnection(id, connection, setup.previewStore, bindCallbacks(id, false))
                : Layer.effect(BackendEntry, Effect.fail(new UnknownBackend({ backendId: key }))),
            { idleTimeToLive: Duration.infinity }
          ),
        setup,
        connection.reactivity
      )
      return pool.service
    })
  )

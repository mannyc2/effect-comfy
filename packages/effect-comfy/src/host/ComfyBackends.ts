/**
 * Manages a pool of isolated ComfyUI backends backed by `LayerMap`, `Layer.fresh`,
 * and STM (`TxSubscriptionRef` + `TxRef`).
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
  Duration,
  Effect,
  Formatter,
  HashMap,
  Layer,
  LayerMap,
  Number as EffectNumber,
  Option,
  Order,
  Record,
  Schema,
  type Scope,
  Stream,
  String,
  TxRef,
  TxSubscriptionRef
} from "effect"
import { HttpClient } from "effect/http"
import { Socket } from "effect/socket"
import * as ComfyConnection from "../ComfyConnection.ts"
import type * as ComfySchema from "../ComfySchema.ts"
import type { BackendProcedures, ProcedureFn } from "../internal/operations.ts"
import * as Previews from "../internal/previews.ts"
import { NoAvailableBackend, NoBackendReason, UnknownBackend } from "./HostError.ts"
import { BackendHealth, BackendId, type BackendSnapshot, BackendTag } from "./HostSchema.ts"
import {
  BackendEntry,
  type BackendHandle,
  makeBackendLayer,
  makeBackendLayerFromConnection
} from "./internal/backendHandle.ts"

export type { BackendHandle, BackendProcedures, ProcedureFn }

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
  /** Capability / pool labels (e.g. `["a100", "flux"]`). */
  readonly tags?: ReadonlyArray<BackendTag> | undefined
  /** Optional admission cap on `(queueRunning + queuePending + inFlight)`. Must be a positive integer. */
  readonly maxQueueDepth?: number | undefined
  /** Whether to eagerly connect this backend's WebSocket on startup. Default: `false`. */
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
 * in-flight slot reservations, and graceful draining.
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
     * Atomically checks eligibility (not draining, not unhealthy, below
     * `maxQueueDepth`) and increments `inFlight` inside `Effect.tx`,
     * decrementing when the scope closes.
     */
    readonly reserve: (id: BackendId) => Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope>
    /**
     * Atomically picks the best eligible backend and increments its `inFlight`
     * counter inside `Effect.tx`, decrementing when the scope closes.
     */
    readonly acquireEligible: (options?: SelectionOptions) => Effect.Effect<BackendId, NoAvailableBackend, Scope.Scope>
    /**
     * Runs `run` inside one atomic `Effect.tx` with a `select` helper that
     * picks an eligible backend and reserves an `inFlight` slot. If `select`
     * was invoked, the `inFlight` slot is automatically released when the
     * enclosing `Scope` closes.
     *
     * Used to compose `PromptDirectory.getOrReserve` with pool admission in a
     * single lock-free transaction.
     */
    readonly reserveWith: <A, E, R>(
      run: (
        select: (options?: SelectionOptions) => Effect.Effect<BackendId, NoAvailableBackend>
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
    /** Latest cached live preview frame observed from any backend in the pool. */
    readonly preview: (promptId: ComfySchema.PromptId) => Effect.Effect<Option.Option<LivePreview>>
  }
>()("effect-comfy/host/ComfyBackends") {}

interface BackendRecord {
  readonly snapshot: BackendSnapshot
  readonly baseHealth: BackendHealth
  readonly draining: boolean
}

const decodeBackendId = Schema.decodeUnknownOption(BackendId)
const decodeBackendTag = Schema.decodeUnknownOption(BackendTag)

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
  tags: ReadonlyArray<BackendTag> | undefined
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

const healthFromConnection = (state: ComfyConnection.ConnectionState): BackendHealth =>
  ComfyConnection.ConnectionState.match(state, {
    Idle: () => BackendHealth.cases.Unknown.make({}),
    Connecting: () => BackendHealth.cases.Unknown.make({}),
    Connected: () => BackendHealth.cases.Healthy.make({}),
    Reconnecting: () => BackendHealth.cases.Degraded.make({ reason: "WebSocket reconnecting" }),
    GaveUp: () => BackendHealth.cases.Unhealthy.make({ reason: "WebSocket gave up reconnecting" })
  })

const healthRank = (health: BackendHealth): number =>
  BackendHealth.match(health, {
    Healthy: () => 0,
    Unknown: () => 1,
    Degraded: () => 2,
    Draining: () => 3,
    Unhealthy: () => 4
  })

const effectiveLoad = (snapshot: BackendSnapshot): number =>
  (snapshot.queueRunning + snapshot.queuePending + snapshot.inFlight) / snapshot.weight

const byIdOrder: Order.Order<BackendSnapshot> = Order.mapInput(String.Order, (snapshot) => snapshot.id)
const byRankAndLoad: Order.Order<BackendSnapshot> = Order.combine(
  Order.mapInput(EffectNumber.Order, (snapshot) => healthRank(snapshot.health)),
  Order.mapInput(EffectNumber.Order, (snapshot) => effectiveLoad(snapshot))
)

const sortedSnapshots = (map: HashMap.HashMap<BackendId, BackendRecord>): ReadonlyArray<BackendSnapshot> =>
  Array.sort(
    Array.map(Array.fromIterable(HashMap.values(map)), (record) => record.snapshot),
    byIdOrder
  )

const hasAllTags = (backendTags: ReadonlyArray<BackendTag>, required: ReadonlyArray<string>): boolean =>
  Array.every(required, (tag) => Array.some(backendTags, (present) => present === tag))

const buildPool = Effect.fnUntraced(function* <R>(
  initial: ReadonlyArray<readonly [BackendId, BackendRecord]>,
  makeLayerMap: (
    bindConnectionState: (
      id: BackendId
    ) => Effect.Effect<(state: ComfyConnection.ConnectionState) => Effect.Effect<void>>
  ) => Effect.Effect<LayerMap.LayerMap<BackendId, BackendEntry, UnknownBackend>, never, Scope.Scope | R>,
  previewStore: Previews.PreviewStore["Service"]
) {
  const stateRef = yield* TxSubscriptionRef.make(HashMap.fromIterable(initial))
  const generationsRef = yield* TxRef.make(HashMap.empty<BackendId, number>())
  const cursorRef = yield* TxRef.make(0)

  const bumpGeneration = (id: BackendId): Effect.Effect<number> =>
    Effect.tx(
      TxRef.modify(generationsRef, (map) => {
        const next = Option.getOrElse(HashMap.get(map, id), () => 0) + 1
        return [next, HashMap.set(map, id, next)]
      })
    )

  const onConnectionState = (
    id: BackendId,
    generation: number,
    connection: ComfyConnection.ConnectionState
  ): Effect.Effect<void> =>
    Effect.flatMap(DateTime.now, (now) =>
      Effect.tx(
        Effect.gen(function* () {
          const currentGen = Option.getOrElse(HashMap.get(yield* TxRef.get(generationsRef), id), () => 0)
          if (currentGen !== generation) {
            return
          }
          yield* TxSubscriptionRef.update(stateRef, (map) =>
            HashMap.modify(map, id, (record) => {
              const baseHealth = healthFromConnection(connection)
              const health = record.draining ? BackendHealth.cases.Draining.make({}) : baseHealth
              const lastSeen = ComfyConnection.ConnectionState.guards.Connected(connection)
                ? now
                : record.snapshot.lastSeen
              return {
                ...record,
                baseHealth,
                snapshot: {
                  ...record.snapshot,
                  connection,
                  health,
                  ...(lastSeen === undefined ? {} : { lastSeen })
                }
              }
            })
          )
        })
      )
    )

  const bindConnectionState = (
    id: BackendId
  ): Effect.Effect<(state: ComfyConnection.ConnectionState) => Effect.Effect<void>> =>
    Effect.map(bumpGeneration(id), (generation) => (state) => onConnectionState(id, generation, state))

  const layerMap = yield* makeLayerMap((id) => bindConnectionState(id))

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

  const reserve = (id: BackendId): Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope> =>
    Effect.acquireRelease(
      Effect.tx(
        Effect.gen(function* () {
          const map = yield* TxSubscriptionRef.get(stateRef)
          const found = HashMap.get(map, id)
          if (Option.isNone(found)) {
            return yield* new UnknownBackend({ backendId: id })
          }
          const current = found.value.snapshot
          if (found.value.draining || BackendHealth.guards.Draining(current.health)) {
            return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.AllDraining.make({}) })
          }
          if (BackendHealth.guards.Unhealthy(current.health)) {
            return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.AllUnhealthy.make({}) })
          }
          const load = current.queueRunning + current.queuePending + current.inFlight
          if (current.maxQueueDepth !== undefined && load >= current.maxQueueDepth) {
            return yield* new NoAvailableBackend({
              reason: NoBackendReason.cases.AllBusy.make({ maxQueueDepth: current.maxQueueDepth })
            })
          }
          return yield* incrementInFlightTx(id, map)
        })
      ),
      () => decrementInFlight(id)
    )

  const selectAndIncrementTx = (options?: SelectionOptions): Effect.Effect<BackendId, NoAvailableBackend> =>
    Effect.gen(function* () {
      const map = yield* TxSubscriptionRef.get(stateRef)
      const all = sortedSnapshots(map)
      if (!Array.isReadonlyArrayNonEmpty(all)) {
        return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
      }
      const nonDraining = Array.filter(all, (item) => !BackendHealth.guards.Draining(item.health))
      if (!Array.isReadonlyArrayNonEmpty(nonDraining)) {
        return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.AllDraining.make({}) })
      }
      const healthy = Array.filter(nonDraining, (item) => !BackendHealth.guards.Unhealthy(item.health))
      if (!Array.isReadonlyArrayNonEmpty(healthy)) {
        return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.AllUnhealthy.make({}) })
      }
      const requiredTags = options?.requiredTags ?? []
      const tagged = Array.isReadonlyArrayNonEmpty(requiredTags)
        ? Array.filter(healthy, (item) => hasAllTags(item.tags, requiredTags))
        : healthy
      if (!Array.isReadonlyArrayNonEmpty(tagged)) {
        return yield* new NoAvailableBackend({
          reason: NoBackendReason.cases.NoMatchingTags.make({ requiredTags })
        })
      }
      const withCapacity = Array.filter(
        tagged,
        (item) =>
          item.maxQueueDepth === undefined || item.queueRunning + item.queuePending + item.inFlight < item.maxQueueDepth
      )
      if (!Array.isReadonlyArrayNonEmpty(withCapacity)) {
        const cap = Option.getOrUndefined(Array.findFirst(tagged, (item) => Option.fromUndefinedOr(item.maxQueueDepth)))
        return yield* new NoAvailableBackend({
          reason: NoBackendReason.cases.AllBusy.make(cap === undefined ? {} : { maxQueueDepth: cap })
        })
      }

      // Deterministic cursor breaks exact ties evenly across idle backends so
      // concurrent requests never pile onto backend #0.
      const cursor = yield* TxRef.modify(cursorRef, (n) => [n, EffectNumber.increment(n)])
      const start = cursor % withCapacity.length
      const rotated = [...Array.drop(withCapacity, start), ...Array.take(withCapacity, start)]
      const chosen = Array.isReadonlyArrayNonEmpty(rotated) ? Array.min(rotated, byRankAndLoad) : withCapacity[0]
      yield* incrementInFlightTx(chosen.id, map)
      return chosen.id
    })

  const reserveWith = <A, E, R2>(
    run: (
      select: (options?: SelectionOptions) => Effect.Effect<BackendId, NoAvailableBackend>
    ) => Effect.Effect<A, E, R2>
  ): Effect.Effect<A, E, R2 | Scope.Scope> =>
    Effect.map(
      Effect.acquireRelease(
        Effect.tx(
          Effect.gen(function* () {
            const claimed = yield* TxRef.make<ReadonlyArray<BackendId>>([])
            const select = (options?: SelectionOptions) =>
              Effect.gen(function* () {
                const id = yield* selectAndIncrementTx(options)
                yield* TxRef.update(claimed, (prev) => [...prev, id])
                return id
              })
            const value = yield* run((options) => select(options))
            const reserved = yield* TxRef.get(claimed)
            return { value, reserved }
          })
        ),
        ({ reserved }) => Effect.forEach(reserved, (id) => decrementInFlight(id), { discard: true })
      ),
      ({ value }) => value
    )

  const acquireEligible = (options?: SelectionOptions): Effect.Effect<BackendId, NoAvailableBackend, Scope.Scope> =>
    reserveWith((select) => select(options))

  const drain = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    Effect.tx(
      Effect.gen(function* () {
        const map = yield* TxSubscriptionRef.get(stateRef)
        const found = HashMap.get(map, id)
        if (Option.isNone(found)) {
          return yield* new UnknownBackend({ backendId: id })
        }
        return yield* TxSubscriptionRef.set(
          stateRef,
          HashMap.set(map, id, {
            ...found.value,
            draining: true,
            snapshot: { ...found.value.snapshot, health: BackendHealth.cases.Draining.make({}) }
          })
        )
      })
    )

  const undrain = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    Effect.tx(
      Effect.gen(function* () {
        const map = yield* TxSubscriptionRef.get(stateRef)
        const found = HashMap.get(map, id)
        if (Option.isNone(found)) {
          return yield* new UnknownBackend({ backendId: id })
        }
        return yield* TxSubscriptionRef.set(
          stateRef,
          HashMap.set(map, id, {
            ...found.value,
            draining: false,
            snapshot: { ...found.value.snapshot, health: found.value.baseHealth }
          })
        )
      })
    )

  const invalidate = (id: BackendId): Effect.Effect<void, UnknownBackend> =>
    Effect.gen(function* () {
      if (!(yield* has(id))) {
        return yield* new UnknownBackend({ backendId: id })
      }
      yield* bumpGeneration(id)
      return yield* layerMap.invalidate(id)
    })

  return ComfyBackends.of({
    has,
    ids,
    get,
    snapshots,
    changes,
    snapshot,
    reserve,
    acquireEligible,
    reserveWith,
    drain,
    undrain,
    invalidate,
    preview: (promptId) => previewStore.get(promptId)
  })
})

/**
 * Static pool of named ComfyUI backends.
 *
 * Dies with `ComfyConnection.InvalidOption` when `backends` is empty, any key
 * is not a valid `BackendId`, any `weight` is not finite and positive, any
 * `maxQueueDepth` is not a positive integer, any tag is not a valid
 * `BackendTag`, or `idleTimeToLive` is invalid.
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
      const idleTimeToLive = yield* validateIdleTtl(options?.idleTimeToLive)
      const validated = yield* Effect.forEach(entries, ([rawId, spec]) =>
        Effect.gen(function* () {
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
            record: {
              snapshot: initialSnapshot(decoded.value, weight, tags, maxQueueDepth),
              baseHealth: BackendHealth.cases.Unknown.make({}),
              draining: false
            } satisfies BackendRecord
          }
        })
      )
      const specById = HashMap.fromIterable(Array.map(validated, (item) => [item.id, item.spec] as const))
      const existingPreviews = yield* Effect.serviceOption(Previews.PreviewStore)
      const previewStore = Option.isSome(existingPreviews) ? existingPreviews.value : yield* Previews.make()
      // Pin the platform services provided to `ComfyBackends.layer` inside each
      // backend layer so `RcMap.get`'s caller-context merge cannot overwrite
      // the pool's `HttpClient` or `WebSocketConstructor` with a caller's own.
      const httpClient = yield* HttpClient.HttpClient
      const webSocketConstructor = yield* Socket.WebSocketConstructor
      const backendPlatform = Layer.merge(
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)
      )

      return yield* buildPool(
        Array.map(validated, (item) => [item.id, item.record] as const),
        (bindConnectionState) =>
          LayerMap.make(
            (id: BackendId) =>
              Option.match(HashMap.get(specById, id), {
                onNone: () => Layer.effect(BackendEntry, Effect.fail(new UnknownBackend({ backendId: id }))),
                onSome: (spec) =>
                  makeBackendLayer(id, spec.connection, previewStore, bindConnectionState(id)).pipe(
                    Layer.provide(backendPlatform)
                  )
              }),
            { idleTimeToLive }
          ),
        previewStore
      )
    })
  )

/**
 * Adapts a single `ComfyConnection` into a one-backend `ComfyBackends` pool so
 * `MultiHost` can serve a single ComfyUI server with identical semantics to
 * `ComfyHost`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerFromConnection = (
  id: BackendId = defaultBackendId
): Layer.Layer<ComfyBackends, never, ComfyConnection.ComfyConnection> =>
  Layer.effect(
    ComfyBackends,
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const existingPreviews = yield* Effect.serviceOption(Previews.PreviewStore)
      const previewStore = Option.isSome(existingPreviews) ? existingPreviews.value : yield* Previews.make()
      const record: BackendRecord = {
        snapshot: initialSnapshot(id, 1, [], undefined),
        baseHealth: BackendHealth.cases.Unknown.make({}),
        draining: false
      }
      return yield* buildPool(
        [[id, record]],
        (bindConnectionState) =>
          LayerMap.make(
            (key: BackendId) =>
              key === id
                ? makeBackendLayerFromConnection(id, connection, previewStore, bindConnectionState(id))
                : Layer.effect(BackendEntry, Effect.fail(new UnknownBackend({ backendId: key }))),
            { idleTimeToLive: Duration.infinity }
          ),
        previewStore
      )
    })
  )

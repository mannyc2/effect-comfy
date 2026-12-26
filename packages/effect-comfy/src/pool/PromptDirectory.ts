/**
 * Tracks which ComfyUI backend owns each `PromptId` (and which backends hold
 * each local output or uploaded `ImageRef`) so retries of `QueuePrompt`,
 * `Run`, and `RunTemplate` are at-most-once across a multi-GPU fleet,
 * prompt-affine operations (`WatchPrompt`, `GetHistory`, `CancelQueued`,
 * `Interrupt`, `DeleteHistory`, `GetImage`) route directly to the right
 * backend, and an upload a write loads is copied to the backend that runs it
 * only when that backend lacks it.
 *
 * - `layerMemory` is backed by `TxHashMap` + `TxQueue`, so `getOrReserve`
 *   composes inside `Effect.tx` with the pool's slot reservation, making
 *   duplicate-prompt detection and in-flight slot reservation one atomic,
 *   lock-free transaction.
 * - `layerKeyValueStore` layers a hydrated STM cache over any
 *   `effect/persistence/KeyValueStore` (filesystem, SQL, memory) via
 *   `KeyValueStore.toSchemaStore`, preserving atomic STM reservations while
 *   surviving host restarts.
 *
 * @since 0.0.3
 */
import {
  Array,
  type Cause,
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Fiber,
  Formatter,
  Layer,
  Match,
  Number as EffectNumber,
  Option,
  Order,
  Schema,
  String,
  TxHashMap,
  TxQueue,
  TxRef
} from "effect"
import { Digest } from "effect/crypto"
import { KeyValueStore } from "effect/persistence"
import * as ComfyConnection from "../ComfyConnection.ts"
import { type ImageRef, PromptId } from "../ComfySchema.ts"
import { BackendId, PromptOwner } from "./PoolSchema.ts"

/**
 * Result of `PromptDirectory.getOrReserve`.
 *
 * @since 0.0.3
 * @category models
 */
export interface PromptReservation {
  readonly backendId: BackendId
  /** `true` when an existing ownership record was found rather than newly reserved. */
  readonly existing: boolean
}

/**
 * Input accepted by `PromptDirectory.set`. `recordedAt` defaults to
 * `DateTime.now` when omitted.
 *
 * @since 0.0.3
 * @category models
 */
export interface PromptOwnerInput {
  readonly backendId: BackendId
  readonly uncertain: boolean
  readonly recordedAt?: DateTime.Utc | undefined
}

/**
 * What `PromptDirectory` knows of one file. `version` changes each time the
 * file is recorded anew (`recordArtifact`), not when a copy of it is, so a
 * copier can tell whether what it read is still the file.
 *
 * @since 0.0.4
 * @category models
 */
export interface ArtifactRecord {
  readonly holders: Array.NonEmptyReadonlyArray<BackendId>
  readonly version: number
}

/**
 * Service mapping `PromptId`s to their owning `BackendId`, and `ImageRef`s to
 * the backends that hold them.
 *
 * @since 0.0.3
 * @category services
 */
export class PromptDirectory extends Context.Service<
  PromptDirectory,
  {
    /**
     * Atomically returns the existing owner for `promptId`, or runs `choose`
     * and records `promptId -> backendId` with `uncertain: true`.
     */
    readonly getOrReserve: <E, R>(
      promptId: PromptId,
      choose: Effect.Effect<BackendId, E, R>
    ) => Effect.Effect<PromptReservation, E, R>
    /** Looks up the recorded owner of `promptId`, if present and unexpired. */
    readonly get: (promptId: PromptId) => Effect.Effect<Option.Option<PromptOwner>>
    /** Records or updates the owner of `promptId` (`recordedAt` defaults to `DateTime.now`). */
    readonly set: (promptId: PromptId, owner: PromptOwnerInput) => Effect.Effect<void>
    /**
     * Releases a reservation ONLY when `promptId` is still owned by `backendId`
     * and marked `uncertain: true` (for definite pre-dispatch failures such as
     * `PromptValidationError` or `TemplateInvalid`).
     */
    readonly release: (promptId: PromptId, backendId: BackendId) => Effect.Effect<void>
    /**
     * Removes ownership of `promptId` when still owned by `backendId`,
     * regardless of `uncertain` (used when `backendId` is no longer in the pool).
     */
    readonly evict: (promptId: PromptId, backendId: BackendId) => Effect.Effect<void>
    /**
     * Records that `backendId` holds a new file at `ref`: an upload, or an
     * output a run made. An upload is the one file its name means in the pool,
     * so any other backend recorded for it is forgotten. An output or temp file
     * is not: each backend numbers its own from 1, so every backend that made
     * one of the name stays recorded, each for a file of its own. The pool
     * passes each ref with its subfolder written one way (`pets/cats`, never
     * `pets/cats/` or `./pets//cats`), so one file has one key.
     */
    readonly recordArtifact: (ref: ImageRef, backendId: BackendId) => Effect.Effect<void>
    /**
     * Records that `to` holds a copy of the file at `ref`, besides the
     * backends already recorded for it. `version` is the one `getArtifact`
     * gave before the copy was read. Nothing is recorded when the file has
     * another by now: it was recorded anew while the copy was made, so `to`
     * holds an older file.
     */
    readonly recordCopy: (ref: ImageRef, version: number, to: BackendId) => Effect.Effect<void>
    /** The backends `locateArtifact` gives for `ref`, with the version of the file they hold. */
    readonly getArtifact: (ref: ImageRef) => Effect.Effect<Option.Option<ArtifactRecord>>
    /**
     * The backends known to hold `ref`, unexpired: the one it was recorded on
     * last, then those it was copied to, in the order they were. Those of an
     * output or temp file hold different files (`recordArtifact`). Empty when
     * none is known. The pool asks with the subfolder written as `recordArtifact` got
     * it; a caller asking directly should write it the same way.
     */
    readonly locateArtifact: (ref: ImageRef) => Effect.Effect<ReadonlyArray<BackendId>>
  }
>()("effect-comfy/pool/PromptDirectory") {}

/**
 * Options for `PromptDirectory.layerMemory`.
 *
 * @since 0.0.3
 * @category models
 */
export interface MemoryOptions {
  /** Maximum number of prompt ownership entries kept in memory. Default: `50_000`. */
  readonly capacity?: number | undefined
  /** Maximum number of artifact affinity entries kept in memory. Default: `50_000`. */
  readonly artifactCapacity?: number | undefined
  /** How long each entry stays valid (measured on the monotonic clock). Default: 24 hours. */
  readonly ttl?: Duration.Input | undefined
}

/**
 * Options for `PromptDirectory.layerKeyValueStore`.
 *
 * @since 0.0.3
 * @category models
 */
export interface KeyValueStoreOptions extends MemoryOptions {
  /** Key prefix applied inside the underlying `KeyValueStore`. Default: `"comfy-dir-"`. */
  readonly prefix?: string | undefined
}

const defaultCapacity = 50_000
const defaultTtl = Duration.hours(24)
const defaultKvsPrefix = "comfy-dir-"
const utf8 = new TextEncoder()

const invalid = (option: string, input: unknown, expected: string) =>
  Effect.die(new ComfyConnection.InvalidOption({ option, value: Formatter.format(input), expected }))

const positiveInt = (option: string, input: number | undefined, fallback: number): Effect.Effect<number> => {
  const value = input ?? fallback
  return globalThis.Number.isInteger(value) && value > 0
    ? Effect.succeed(value)
    : invalid(option, value, "a positive integer")
}

const positiveTtl = (
  input: Duration.Input | undefined
): Effect.Effect<{ readonly nanos: bigint; readonly ms: number }> =>
  Option.match(Duration.fromInput(input ?? defaultTtl), {
    onNone: () => invalid("ttl", input, "a duration"),
    onSome: (duration) =>
      Option.match(Duration.isPositive(duration) ? Duration.toNanos(duration) : Option.none(), {
        onNone: () => invalid("ttl", input, "a finite duration longer than zero"),
        onSome: (nanos) => Effect.succeed({ nanos, ms: Duration.toMillis(duration) })
      })
  })

const parseDirectoryOptions = Effect.fnUntraced(function* (options: MemoryOptions | undefined) {
  const capacity = yield* positiveInt("capacity", options?.capacity, defaultCapacity)
  const artifactCapacity = yield* positiveInt("artifactCapacity", options?.artifactCapacity, defaultCapacity)
  const ttl = yield* positiveTtl(options?.ttl)
  return { capacity, artifactCapacity, ttlNanos: ttl.nanos, ttlMs: ttl.ms }
})

const artifactKey = (ref: ImageRef): string => `${ref.type}\0${ref.subfolder}\0${ref.filename}`

interface TimedEntry<V> {
  readonly value: V
  readonly expiresAtNanos: bigint
  readonly seq: number
}

const bySeqOrder = <K, V>(): Order.Order<readonly [K, TimedEntry<V>]> =>
  Order.mapInput(EffectNumber.Order, ([, entry]) => entry.seq)

interface BoundedTxMap<K, V> {
  readonly getTx: (key: K, nowNanos: bigint) => Effect.Effect<Option.Option<V>>
  readonly setTx: (key: K, value: V, nowNanos: bigint) => Effect.Effect<void>
  readonly setWithExpiryTx: (key: K, value: V, expiresAtNanos: bigint, nowNanos: bigint) => Effect.Effect<void>
  readonly removeIfTx: (key: K, predicate: (value: V) => boolean) => Effect.Effect<boolean>
}

const makeBoundedTxMap = <K, V>(
  capacity: number,
  ttlNanos: bigint,
  onEvictTx?: (key: K) => Effect.Effect<void>
): Effect.Effect<BoundedTxMap<K, V>> =>
  Effect.gen(function* () {
    const map = yield* TxHashMap.empty<K, TimedEntry<V>>()
    const order = yield* TxQueue.unbounded<{ readonly key: K; readonly seq: number }>()
    const seqRef = yield* TxRef.make(0)

    const notifyEvictTx = (key: K): Effect.Effect<void> => (onEvictTx === undefined ? Effect.void : onEvictTx(key))

    const getTx = (key: K, nowNanos: bigint): Effect.Effect<Option.Option<V>> =>
      Effect.map(TxHashMap.get(map, key), (found) =>
        Option.map(
          Option.filter(found, (entry) => entry.expiresAtNanos > nowNanos),
          (entry) => entry.value
        )
      )

    const compactOrderTx = (nowNanos: bigint) =>
      Effect.gen(function* () {
        const orderSize = yield* TxQueue.size(order)
        if (orderSize <= capacity * 2) {
          return
        }
        yield* TxQueue.clear(order)
        const entries = yield* TxHashMap.entries(map)
        const live: Array<readonly [K, TimedEntry<V>]> = []
        for (const entry of entries) {
          if (entry[1].expiresAtNanos <= nowNanos) {
            yield* TxHashMap.remove(map, entry[0])
            yield* notifyEvictTx(entry[0])
          } else {
            live.push(entry)
          }
        }
        yield* TxQueue.offerAll(
          order,
          Array.map(Array.sort(live, bySeqOrder<K, V>()), ([key, entry]) => ({ key, seq: entry.seq }))
        )
      })

    const evictTx = (nowNanos: bigint): Effect.Effect<void> =>
      Effect.gen(function* () {
        while ((yield* TxHashMap.size(map)) > capacity) {
          const oldest = yield* TxQueue.poll(order)
          if (Option.isNone(oldest)) {
            break
          }
          const current = yield* TxHashMap.get(map, oldest.value.key)
          if (
            Option.isSome(current) &&
            (current.value.seq === oldest.value.seq || current.value.expiresAtNanos <= nowNanos)
          ) {
            yield* TxHashMap.remove(map, oldest.value.key)
            yield* notifyEvictTx(oldest.value.key)
          }
        }
        yield* compactOrderTx(nowNanos)
      })

    const setWithExpiryTx = (key: K, value: V, expiresAtNanos: bigint, nowNanos: bigint): Effect.Effect<void> =>
      Effect.gen(function* () {
        const seq = yield* TxRef.modify(seqRef, (n) => [n, EffectNumber.increment(n)])
        yield* TxHashMap.set(map, key, { value, expiresAtNanos, seq })
        yield* TxQueue.offer(order, { key, seq })
        yield* evictTx(nowNanos)
      })

    const setTx = (key: K, value: V, nowNanos: bigint): Effect.Effect<void> =>
      setWithExpiryTx(key, value, nowNanos + ttlNanos, nowNanos)

    const removeIfTx = (key: K, predicate: (value: V) => boolean): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const current = yield* TxHashMap.get(map, key)
        if (Option.isSome(current) && predicate(current.value.value)) {
          yield* TxHashMap.remove(map, key)
          return true
        }
        return false
      })

    return { getTx, setTx, setWithExpiryTx, removeIfTx }
  })

interface DirectoryPersistenceHooks {
  readonly onSetPromptTx: (promptId: PromptId, owner: PromptOwner, nowMs: number) => Effect.Effect<void>
  readonly onRemovePromptTx: (promptId: PromptId) => Effect.Effect<void>
  readonly onSetArtifactTx: (key: string, holders: Holders, nowMs: number) => Effect.Effect<void>
}

// The backends holding one file: the one it was recorded on, then its copies,
// or for an output, the others that made one of the name.
type Holders = ArtifactRecord["holders"]

// The version of a file read from storage. A copy ends with the process that
// makes it, so versions need not outlive one.
const storedVersion = 0

const makeDirectory = (
  prompts: BoundedTxMap<PromptId, PromptOwner>,
  artifacts: BoundedTxMap<string, ArtifactRecord>,
  versions: TxRef.TxRef<number>,
  hooks?: DirectoryPersistenceHooks
): PromptDirectory["Service"] => {
  const setArtifact = (key: string, record: ArtifactRecord): Effect.Effect<void> =>
    Effect.tx(
      Effect.gen(function* () {
        yield* artifacts.setTx(key, record, yield* Clock.monotonicTimeNanos)
        if (hooks !== undefined) {
          yield* hooks.onSetArtifactTx(key, record.holders, yield* Clock.currentTimeMillis)
        }
      })
    )

  const getArtifact = (ref: ImageRef): Effect.Effect<Option.Option<ArtifactRecord>> =>
    Effect.tx(Effect.flatMap(Clock.monotonicTimeNanos, (nowNanos) => artifacts.getTx(artifactKey(ref), nowNanos)))

  return PromptDirectory.of({
    getOrReserve: (promptId, choose) =>
      Effect.tx(
        Effect.gen(function* () {
          const nowNanos = yield* Clock.monotonicTimeNanos
          const existing = yield* prompts.getTx(promptId, nowNanos)
          if (Option.isSome(existing)) {
            return { backendId: existing.value.backendId, existing: true }
          }
          const backendId = yield* choose
          const recordedAt = yield* DateTime.now
          const owner: PromptOwner = { backendId, uncertain: true, recordedAt }
          yield* prompts.setTx(promptId, owner, nowNanos)
          if (hooks !== undefined) {
            yield* hooks.onSetPromptTx(promptId, owner, DateTime.toEpochMillis(recordedAt))
          }
          return { backendId, existing: false }
        })
      ),

    get: (promptId) =>
      Effect.tx(Effect.flatMap(Clock.monotonicTimeNanos, (nowNanos) => prompts.getTx(promptId, nowNanos))),

    set: (promptId, input) =>
      Effect.tx(
        Effect.gen(function* () {
          const nowNanos = yield* Clock.monotonicTimeNanos
          const recordedAt = input.recordedAt ?? (yield* DateTime.now)
          const owner: PromptOwner = { backendId: input.backendId, uncertain: input.uncertain, recordedAt }
          yield* prompts.setTx(promptId, owner, nowNanos)
          if (hooks !== undefined) {
            const nowMs =
              input.recordedAt === undefined ? DateTime.toEpochMillis(recordedAt) : yield* Clock.currentTimeMillis
            yield* hooks.onSetPromptTx(promptId, owner, nowMs)
          }
        })
      ),

    release: (promptId, backendId) =>
      Effect.tx(
        Effect.gen(function* () {
          const removed = yield* prompts.removeIfTx(
            promptId,
            (owner) => owner.backendId === backendId && owner.uncertain
          )
          if (removed && hooks !== undefined) {
            yield* hooks.onRemovePromptTx(promptId)
          }
        })
      ),

    evict: (promptId, backendId) =>
      Effect.tx(
        Effect.gen(function* () {
          const removed = yield* prompts.removeIfTx(promptId, (owner) => owner.backendId === backendId)
          if (removed && hooks !== undefined) {
            yield* hooks.onRemovePromptTx(promptId)
          }
        })
      ),

    recordArtifact: (ref, backendId) =>
      Effect.tx(
        Effect.gen(function* () {
          const version = yield* TxRef.modify(versions, (n) => [n + 1, n + 1])
          const others =
            ref.type === "input"
              ? []
              : Option.match(yield* getArtifact(ref), {
                  onNone: () => [],
                  onSome: ({ holders }) => Array.filter(holders, (holder) => holder !== backendId)
                })
          yield* setArtifact(artifactKey(ref), { holders: [backendId, ...others], version })
        })
      ),

    recordCopy: (ref, version, to) =>
      Effect.tx(
        Effect.gen(function* () {
          const found = yield* getArtifact(ref)
          if (Option.isSome(found) && found.value.version === version && !Array.contains(found.value.holders, to)) {
            yield* setArtifact(artifactKey(ref), { holders: Array.append(found.value.holders, to), version })
          }
        })
      ),

    getArtifact: (ref) => getArtifact(ref),

    locateArtifact: (ref) =>
      Effect.map(getArtifact(ref), (found) =>
        Option.match(found, { onNone: () => [], onSome: ({ holders }) => holders })
      )
  })
}

/**
 * Bounded, TTL-expiring in-memory `PromptDirectory` backed by STM
 * (`TxHashMap` + `TxQueue`). Composes atomically inside `Effect.tx`.
 *
 * It ends with the program. After a restart a pool learns from its backends,
 * as it checks them, which prompts are in their queues (since 0.0.12). A prompt
 * that has ended by then, or is sent again before the first check, is made
 * anew. `layerKeyValueStore` remembers those too.
 *
 * Dies with `ComfyConnection.InvalidOption` when `capacity`,
 * `artifactCapacity`, or `ttl` is invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerMemory = (options?: MemoryOptions): Layer.Layer<PromptDirectory> =>
  Layer.effect(
    PromptDirectory,
    Effect.gen(function* () {
      const { artifactCapacity, capacity, ttlNanos } = yield* parseDirectoryOptions(options)
      const prompts = yield* makeBoundedTxMap<PromptId, PromptOwner>(capacity, ttlNanos)
      const artifacts = yield* makeBoundedTxMap<string, ArtifactRecord>(artifactCapacity, ttlNanos)
      return makeDirectory(prompts, artifacts, yield* TxRef.make(storedVersion))
    })
  )

const PersistedPrompt = Schema.Struct({
  promptId: PromptId,
  owner: PromptOwner,
  expiresAtMs: Schema.Finite
})

const PersistedArtifact = Schema.Struct({
  artifactKey: Schema.String,
  backendIds: Schema.NonEmptyArray(BackendId),
  expiresAtMs: Schema.Finite
})

type PersistOp =
  | {
      readonly kind: "SetPrompt"
      readonly promptId: PromptId
      readonly owner: PromptOwner
      readonly expiresAtMs: number
    }
  | { readonly kind: "RemovePrompt"; readonly promptId: PromptId }
  | {
      readonly kind: "SetArtifact"
      readonly artifactKey: string
      readonly backendIds: Holders
      readonly expiresAtMs: number
    }
  | { readonly kind: "RemoveArtifact"; readonly artifactKey: string }

interface HydratedItem<K, V> {
  readonly storeKey: string
  readonly key: K
  readonly value: V
  readonly expiresAtMs: number
}

const byExpiryAsc = <K, V>(): Order.Order<HydratedItem<K, V>> =>
  Order.combine(
    Order.mapInput(EffectNumber.Order, (item: HydratedItem<K, V>) => item.expiresAtMs),
    Order.mapInput(String.Order, (item: HydratedItem<K, V>) => item.storeKey)
  )

const hydrateStore = Effect.fnUntraced(function* <
  S extends Schema.Codec<{ readonly expiresAtMs: number }, unknown>,
  K,
  V
>(options: {
  readonly label: string
  readonly store: KeyValueStore.SchemaStore<S>
  readonly target: BoundedTxMap<K, V>
  readonly capacity: number
  readonly startWallMs: number
  readonly startMonoNanos: bigint
  readonly extract: (stored: S["Type"]) => readonly [K, V]
}) {
  const { capacity, extract, label, startMonoNanos, startWallMs, store, target } = options
  const keys = yield* store.keys.pipe(
    Effect.catch((error) =>
      Effect.andThen(
        Effect.logWarning(`PromptDirectory failed to list persisted ${label}`, error),
        Effect.succeed(Array.empty<string>())
      )
    )
  )
  const removeKey = (storeKey: string, reason: string) =>
    store
      .remove(storeKey)
      .pipe(Effect.catch((error) => Effect.logWarning(`PromptDirectory failed to prune ${reason} ${label}`, error)))

  const live: Array<HydratedItem<K, V>> = []
  for (const storeKey of keys) {
    const stored = yield* store
      .get(storeKey)
      .pipe(
        Effect.catch((error) =>
          Effect.andThen(
            Effect.logWarning(`PromptDirectory skipped unreadable ${label} entry`, error),
            Effect.andThen(removeKey(storeKey, "unreadable"), Effect.succeedNone)
          )
        )
      )
    if (Option.isNone(stored)) {
      continue
    }
    if (stored.value.expiresAtMs <= startWallMs) {
      yield* removeKey(storeKey, "expired")
      continue
    }
    const [key, value] = extract(stored.value)
    live.push({ storeKey, key, value, expiresAtMs: stored.value.expiresAtMs })
  }

  // Sort oldest-expiring first so capacity pruning always evicts the oldest
  // entries deterministically rather than depending on filesystem key order.
  const sorted = Array.sort(live, byExpiryAsc<K, V>())
  const overflow = Math.max(0, sorted.length - capacity)
  for (const stale of Array.take(sorted, overflow)) {
    yield* removeKey(stale.storeKey, "over-capacity")
  }
  for (const item of Array.drop(sorted, overflow)) {
    const remainingMs = item.expiresAtMs - startWallMs
    const expiresAtNanos = startMonoNanos + BigInt(Math.ceil(remainingMs * 1_000_000))
    yield* Effect.tx(target.setWithExpiryTx(item.key, item.value, expiresAtNanos, startMonoNanos))
  }
})

/**
 * Durable `PromptDirectory` backed by any `effect/persistence/KeyValueStore`
 * (filesystem, SQL, or memory) via `KeyValueStore.toSchemaStore`.
 *
 * Hydrates unexpired prompt ownership and artifact mappings (each file with
 * every backend known to hold it) on startup into an
 * STM `TxHashMap` so `getOrReserve` stays lock-free and composable inside
 * `Effect.tx`, while atomically queueing writes and evictions onto a scoped
 * `TxQueue` and flushing all pending entries cleanly via `TxQueue.end` before
 * shutdown. Storage keys are lowercase SHA-256 hex digests, avoiding
 * case-insensitive filesystem collisions and path-length limits. An entry it
 * cannot read, such as an artifact 0.0.3 stored with one backend, is dropped.
 *
 * Dies with `ComfyConnection.InvalidOption` when `capacity`,
 * `artifactCapacity`, or `ttl` is invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerKeyValueStore = (
  options?: KeyValueStoreOptions
): Layer.Layer<PromptDirectory, never, KeyValueStore.KeyValueStore> =>
  Layer.effect(
    PromptDirectory,
    Effect.gen(function* () {
      const { artifactCapacity, capacity, ttlMs, ttlNanos } = yield* parseDirectoryOptions(options)
      const basePrefix = options?.prefix ?? defaultKvsPrefix

      const digest = yield* Digest.Digest
      const hashKey = (raw: string): Effect.Effect<string> => digest.digestHex(Digest.sha256, utf8.encode(raw))

      const kvs = yield* KeyValueStore.KeyValueStore
      const promptStore = KeyValueStore.toSchemaStore(KeyValueStore.prefix(kvs, `${basePrefix}p-`), PersistedPrompt)
      const artifactStore = KeyValueStore.toSchemaStore(KeyValueStore.prefix(kvs, `${basePrefix}a-`), PersistedArtifact)

      const pendingWrites = yield* TxQueue.unbounded<PersistOp, Cause.Done>()
      const enqueueTx = (op: PersistOp): Effect.Effect<void> => Effect.asVoid(TxQueue.offer(pendingWrites, op))

      const prompts = yield* makeBoundedTxMap<PromptId, PromptOwner>(capacity, ttlNanos, (promptId) =>
        enqueueTx({ kind: "RemovePrompt", promptId })
      )
      const artifacts = yield* makeBoundedTxMap<string, ArtifactRecord>(artifactCapacity, ttlNanos, (key) =>
        enqueueTx({ kind: "RemoveArtifact", artifactKey: key })
      )

      const applyPersistOp = (op: PersistOp): Effect.Effect<void> =>
        Match.value(op).pipe(
          Match.when({ kind: "SetPrompt" }, ({ promptId, owner, expiresAtMs }) =>
            Effect.flatMap(hashKey(promptId), (key) => promptStore.set(key, { promptId, owner, expiresAtMs }))
          ),
          Match.when({ kind: "RemovePrompt" }, ({ promptId }) =>
            Effect.flatMap(hashKey(promptId), (key) => promptStore.remove(key))
          ),
          Match.when({ kind: "SetArtifact" }, ({ artifactKey: rawKey, backendIds, expiresAtMs }) =>
            Effect.flatMap(hashKey(rawKey), (key) =>
              artifactStore.set(key, { artifactKey: rawKey, backendIds, expiresAtMs })
            )
          ),
          Match.when({ kind: "RemoveArtifact" }, ({ artifactKey: rawKey }) =>
            Effect.flatMap(hashKey(rawKey), (key) => artifactStore.remove(key))
          ),
          Match.exhaustive,
          Effect.catchCause((cause) => Effect.logWarning("PromptDirectory KeyValueStore write failed", cause))
        )

      // Hydrate unexpired persisted entries on startup in deterministic expiry order.
      const startWallMs = yield* Clock.currentTimeMillis
      const startMonoNanos = yield* Clock.monotonicTimeNanos

      yield* hydrateStore({
        label: "prompts",
        store: promptStore,
        target: prompts,
        capacity,
        startWallMs,
        startMonoNanos,
        extract: (stored) => [stored.promptId, stored.owner]
      })

      yield* hydrateStore({
        label: "artifacts",
        store: artifactStore,
        target: artifacts,
        capacity: artifactCapacity,
        startWallMs,
        startMonoNanos,
        extract: (stored) => [stored.artifactKey, { holders: stored.backendIds, version: storedVersion }]
      })

      // Single FIFO writer fiber preserves exact STM commit linearization order.
      // Closing the scope runs finalizers LIFO: `TxQueue.end` transitions the
      // queue to Closing, `Fiber.join` waits for every buffered op (including
      // any already-taken op) to flush before `Cause.Done` ends the loop cleanly.
      const writerLoop = Effect.forever(
        Effect.flatMap(TxQueue.take(pendingWrites), (op) => Effect.uninterruptible(applyPersistOp(op)))
      ).pipe(Effect.catchTag("Done", () => Effect.void))

      const writerFiber = yield* Effect.forkScoped(writerLoop, { startImmediately: true })
      yield* Effect.addFinalizer(() => Effect.andThen(TxQueue.end(pendingWrites), Fiber.join(writerFiber)))

      return makeDirectory(prompts, artifacts, yield* TxRef.make(storedVersion), {
        onSetPromptTx: (promptId, owner, nowMs) =>
          enqueueTx({ kind: "SetPrompt", promptId, owner, expiresAtMs: nowMs + ttlMs }),
        onRemovePromptTx: (promptId) => enqueueTx({ kind: "RemovePrompt", promptId }),
        onSetArtifactTx: (key, backendIds, nowMs) =>
          enqueueTx({ kind: "SetArtifact", artifactKey: key, backendIds, expiresAtMs: nowMs + ttlMs })
      })
    })
  ).pipe(Layer.provide(Digest.layerWebCrypto))

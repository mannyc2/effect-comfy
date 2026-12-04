/**
 * Tracks which ComfyUI backend owns each `PromptId` (and each local output or
 * uploaded `ImageRef`) so retries of `QueuePrompt`, `Run`, and `RunTemplate`
 * are at-most-once across a multi-GPU fleet and prompt-affine operations
 * (`WatchPrompt`, `GetHistory`, `CancelQueued`, `Interrupt`, `DeleteHistory`,
 * `GetImage`) route directly to the right backend.
 *
 * `layerMemory` is backed by `TxHashMap` + `TxQueue`, so `getOrReserve`
 * composes inside `Effect.tx` with `ComfyBackends.reserveWith` — making
 * duplicate-prompt detection and in-flight slot reservation one atomic,
 * lock-free transaction.
 *
 * @since 0.0.3
 */
import {
  Array,
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Formatter,
  Layer,
  Number as EffectNumber,
  Option,
  Order,
  TxHashMap,
  TxQueue,
  TxRef
} from "effect"
import * as ComfyConnection from "../ComfyConnection.ts"
import type { ImageRef, PromptId } from "../ComfySchema.ts"
import type { BackendId, PromptOwner } from "./HostSchema.ts"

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
 * Service mapping `PromptId`s and `ImageRef`s to their owning `BackendId`.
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
    /** Records or updates the owner of `promptId`. */
    readonly set: (promptId: PromptId, owner: PromptOwner) => Effect.Effect<void>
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
    /** Records which backend holds an uploaded or generated `ImageRef`. */
    readonly recordArtifact: (ref: ImageRef, backendId: BackendId) => Effect.Effect<void>
    /** Looks up which backend holds an `ImageRef`, if known and unexpired. */
    readonly locateArtifact: (ref: ImageRef) => Effect.Effect<Option.Option<BackendId>>
  }
>()("effect-comfy/host/PromptDirectory") {}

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

const defaultCapacity = 50_000
const defaultTtl = Duration.hours(24)

const invalid = (option: string, input: unknown, expected: string) =>
  Effect.die(new ComfyConnection.InvalidOption({ option, value: Formatter.format(input), expected }))

const positiveInt = (option: string, input: number | undefined, fallback: number): Effect.Effect<number> => {
  const value = input ?? fallback
  return globalThis.Number.isInteger(value) && value > 0
    ? Effect.succeed(value)
    : invalid(option, value, "a positive integer")
}

const positiveTtl = (input: Duration.Input | undefined): Effect.Effect<bigint> =>
  Option.match(Duration.fromInput(input ?? defaultTtl), {
    onNone: () => invalid("ttl", input, "a duration"),
    onSome: (duration) =>
      Option.match(Duration.isPositive(duration) ? Duration.toNanos(duration) : Option.none(), {
        onNone: () => invalid("ttl", input, "a finite duration longer than zero"),
        onSome: (nanos) => Effect.succeed(nanos)
      })
  })

const artifactKey = (ref: ImageRef): string => `${ref.type}\0${ref.subfolder}\0${ref.filename}`

interface TimedEntry<V> {
  readonly value: V
  readonly expiresAtNanos: bigint
  readonly seq: number
}

const bySeqOrder = <K, V>(): Order.Order<readonly [K, TimedEntry<V>]> =>
  Order.mapInput(EffectNumber.Order, ([, entry]) => entry.seq)

const makeBoundedTxMap = <K, V>(capacity: number, ttlNanos: bigint) =>
  Effect.gen(function* () {
    const map = yield* TxHashMap.empty<K, TimedEntry<V>>()
    const order = yield* TxQueue.unbounded<{ readonly key: K; readonly seq: number }>()
    const seqRef = yield* TxRef.make(0)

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
          }
        }
        yield* compactOrderTx(nowNanos)
      })

    const setTx = (key: K, value: V, nowNanos: bigint): Effect.Effect<void> =>
      Effect.gen(function* () {
        const seq = yield* TxRef.modify(seqRef, (n) => [n, EffectNumber.increment(n)])
        yield* TxHashMap.set(map, key, { value, expiresAtNanos: nowNanos + ttlNanos, seq })
        yield* TxQueue.offer(order, { key, seq })
        yield* evictTx(nowNanos)
      })

    const removeIfTx = (key: K, predicate: (value: V) => boolean): Effect.Effect<void> =>
      Effect.gen(function* () {
        const current = yield* TxHashMap.get(map, key)
        if (Option.isSome(current) && predicate(current.value.value)) {
          yield* TxHashMap.remove(map, key)
        }
      })

    return { getTx, setTx, removeIfTx }
  })

/**
 * Bounded, TTL-expiring in-memory `PromptDirectory` backed by STM
 * (`TxHashMap` + `TxQueue`). Composes atomically inside `Effect.tx`.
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
      const capacity = yield* positiveInt("capacity", options?.capacity, defaultCapacity)
      const artifactCapacity = yield* positiveInt("artifactCapacity", options?.artifactCapacity, defaultCapacity)
      const ttlNanos = yield* positiveTtl(options?.ttl)
      const prompts = yield* makeBoundedTxMap<PromptId, PromptOwner>(capacity, ttlNanos)
      const artifacts = yield* makeBoundedTxMap<string, BackendId>(artifactCapacity, ttlNanos)

      const getOrReserve = <E, R>(
        promptId: PromptId,
        choose: Effect.Effect<BackendId, E, R>
      ): Effect.Effect<PromptReservation, E, R> =>
        Effect.tx(
          Effect.gen(function* () {
            const nowNanos = yield* Clock.monotonicTimeNanos
            const existing = yield* prompts.getTx(promptId, nowNanos)
            if (Option.isSome(existing)) {
              return { backendId: existing.value.backendId, existing: true }
            }
            const backendId = yield* choose
            const recordedAt = yield* DateTime.now
            yield* prompts.setTx(promptId, { backendId, uncertain: true, recordedAt }, nowNanos)
            return { backendId, existing: false }
          })
        )

      const get = (promptId: PromptId): Effect.Effect<Option.Option<PromptOwner>> =>
        Effect.tx(Effect.flatMap(Clock.monotonicTimeNanos, (nowNanos) => prompts.getTx(promptId, nowNanos)))

      const set = (promptId: PromptId, owner: PromptOwner): Effect.Effect<void> =>
        Effect.tx(Effect.flatMap(Clock.monotonicTimeNanos, (nowNanos) => prompts.setTx(promptId, owner, nowNanos)))

      const release = (promptId: PromptId, backendId: BackendId): Effect.Effect<void> =>
        Effect.tx(prompts.removeIfTx(promptId, (owner) => owner.backendId === backendId && owner.uncertain))

      const evict = (promptId: PromptId, backendId: BackendId): Effect.Effect<void> =>
        Effect.tx(prompts.removeIfTx(promptId, (owner) => owner.backendId === backendId))

      const recordArtifact = (ref: ImageRef, backendId: BackendId): Effect.Effect<void> =>
        Effect.tx(
          Effect.flatMap(Clock.monotonicTimeNanos, (nowNanos) => artifacts.setTx(artifactKey(ref), backendId, nowNanos))
        )

      const locateArtifact = (ref: ImageRef): Effect.Effect<Option.Option<BackendId>> =>
        Effect.tx(Effect.flatMap(Clock.monotonicTimeNanos, (nowNanos) => artifacts.getTx(artifactKey(ref), nowNanos)))

      return PromptDirectory.of({
        getOrReserve,
        get,
        set,
        release,
        evict,
        recordArtifact,
        locateArtifact
      })
    })
  )

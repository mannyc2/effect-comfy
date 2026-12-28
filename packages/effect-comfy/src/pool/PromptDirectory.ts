/**
 * Tracks which ComfyUI backend owns each `PromptId` (and which backends hold
 * each local output or uploaded `ImageRef`) so retries of `QueuePrompt`,
 * `Run`, and `RunTemplate` are at-most-once across a multi-GPU fleet,
 * prompt-affine operations (`WatchPrompt`, `GetHistory`, `CancelQueued`,
 * `Interrupt`, `DeleteHistory`, `GetImage`) route directly to the right
 * backend, and an upload a write loads is copied to the backend that runs it
 * only when that backend lacks it.
 *
 * It is the `promptDirectory` option of a pool (`ComfyBackends.layer`), whose
 * health checks and clients all go by the one:
 *
 * - `memory`, the default, keeps it in memory. Each call is a transaction, so
 *   `getOrReserve` composes inside `Effect.tx` with the pool's slot
 *   reservation: whether a prompt is a repeat, and the slot of one that is
 *   not, are settled at once.
 * - `keyValueStore` does the same, and keeps a copy in any
 *   `effect/persistence/KeyValueStore` (files, SQL, memory), so what it knows
 *   outlives a restart of the host.
 *
 * @since 0.0.3
 */
import { Array, DateTime, Duration, Effect, Layer, Option, Schema, type Scope, TxRef } from "effect"
import { Digest } from "effect/crypto"
import { KeyValueStore } from "effect/persistence"
import { type ImageRef, PromptId } from "../ComfySchema.ts"
import * as CheckOption from "../internal/checkOption.ts"
import * as BoundedTxMap from "./internal/boundedTxMap.ts"
import * as PersistedTxMap from "./internal/persistedTxMap.ts"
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
  /**
   * Whether the file was uploaded in place of any other of its name
   * (`overwrite`). Only then may a copy of it replace a file that a backend has.
   *
   * @since 0.0.16
   */
  readonly replaces?: boolean | undefined
}

/**
 * Maps `PromptId`s to their owning `BackendId`, and `ImageRef`s to the backends
 * that hold them.
 *
 * @since 0.0.3
 * @category models
 */
export interface PromptDirectory {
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
   * `pets/cats/` or `./pets//cats`), so one file has one key. `replaces` (since
   * 0.0.16) is what `getArtifact` then says of it: what it said before, when
   * that is left out.
   */
  readonly recordArtifact: (
    ref: ImageRef,
    backendId: BackendId,
    options?: { readonly replaces?: boolean | undefined }
  ) => Effect.Effect<void>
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

/**
 * Options for `PromptDirectory.memory`.
 *
 * @since 0.0.3
 * @category models
 */
export interface MemoryOptions {
  /** Maximum number of prompt ownership entries kept in memory. Default: `50_000`. */
  readonly capacity?: number | undefined
  /** Maximum number of artifact affinity entries kept in memory. Default: `50_000`. */
  readonly artifactCapacity?: number | undefined
  /**
   * How long each entry stays valid (measured on the monotonic clock). Default:
   * 24 hours. Keep it well over five minutes, which is how often a pool records
   * a prompt that stays in a queue: one whose entry expired can run twice.
   */
  readonly ttl?: Duration.Input | undefined
}

/**
 * Options for `PromptDirectory.keyValueStore`.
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

const limitsOf = Effect.fnUntraced(function* (options: MemoryOptions = {}) {
  return {
    capacity: yield* CheckOption.positiveInteger("capacity", options.capacity ?? defaultCapacity),
    artifactCapacity: yield* CheckOption.positiveInteger(
      "artifactCapacity",
      options.artifactCapacity ?? defaultCapacity
    ),
    timeToLive: yield* CheckOption.positiveDuration("ttl", options.ttl ?? defaultTtl)
  }
})

// The version of a file read from storage. A copy ends with the process that
// makes it, so versions need not outlive one.
const storedVersion = 0

const artifactKey = (ref: ImageRef): string => `${ref.type}\0${ref.subfolder}\0${ref.filename}`

const make = Effect.fnUntraced(function* (
  prompts: BoundedTxMap.BoundedTxMap<PromptId, PromptOwner>,
  artifacts: BoundedTxMap.BoundedTxMap<string, ArtifactRecord>
): Effect.fn.Return<PromptDirectory> {
  // The version of the last file recorded, of any name.
  const versions = yield* TxRef.make(storedVersion)

  const getArtifact = (ref: ImageRef) => artifacts.get(artifactKey(ref))
  const locateArtifact = (ref: ImageRef) =>
    Effect.map(getArtifact(ref), (found) =>
      Option.match(found, { onNone: () => Array.empty<BackendId>(), onSome: ({ holders }) => holders })
    )

  return {
    getOrReserve: (promptId, choose) =>
      Effect.tx(
        Effect.gen(function* () {
          const owner = yield* prompts.get(promptId)
          if (Option.isSome(owner)) {
            return { backendId: owner.value.backendId, existing: true }
          }
          const backendId = yield* choose
          yield* prompts.set(promptId, { backendId, uncertain: true, recordedAt: yield* DateTime.now })
          return { backendId, existing: false }
        })
      ),
    get: (promptId) => prompts.get(promptId),
    set: (promptId, { backendId, recordedAt, uncertain }) =>
      Effect.flatMap(recordedAt === undefined ? DateTime.now : Effect.succeed(recordedAt), (at) =>
        prompts.set(promptId, { backendId, uncertain, recordedAt: at })
      ),
    release: (promptId, backendId) =>
      prompts.removeIf(promptId, (owner) => owner.backendId === backendId && owner.uncertain),
    evict: (promptId, backendId) => prompts.removeIf(promptId, (owner) => owner.backendId === backendId),
    recordArtifact: (ref, backendId, options) =>
      Effect.tx(
        Effect.gen(function* () {
          const { holders, replaces } = Option.getOrElse(yield* getArtifact(ref), () => ({
            holders: [],
            replaces: false
          }))
          const version = yield* TxRef.modify(versions, (last) => [last + 1, last + 1])
          const others = ref.type === "input" ? [] : Array.filter(holders, (holder) => holder !== backendId)
          yield* artifacts.set(artifactKey(ref), {
            holders: [backendId, ...others],
            version,
            replaces: options?.replaces ?? replaces
          })
        })
      ),
    recordCopy: (ref, version, to) =>
      Effect.tx(
        Effect.gen(function* () {
          const found = yield* getArtifact(ref)
          if (Option.isSome(found) && found.value.version === version && !Array.contains(found.value.holders, to)) {
            yield* artifacts.set(artifactKey(ref), { ...found.value, holders: Array.append(found.value.holders, to) })
          }
        })
      ),
    getArtifact,
    locateArtifact
  }
})

/**
 * A `PromptDirectory` in memory, whose entries expire, and leave for newer ones
 * once it is full. Its calls compose inside `Effect.tx`.
 *
 * It ends with the program. After a restart a pool learns from its backends,
 * as it checks them, which prompts are in their queues (since 0.0.12), and the
 * first prompt with an id waits until each has said so once, for at most
 * `healthCheckTimeout` (since 0.0.14). One that did not answer may still have
 * the prompt, which is then made twice. A prompt that has ended by then is made
 * anew. `keyValueStore` remembers those too.
 *
 * Dies with `ComfyConnection.InvalidOption` when `capacity`,
 * `artifactCapacity`, or `ttl` is invalid.
 *
 * @since 0.0.13
 * @category constructors
 */
export const memory = Effect.fnUntraced(function* (options?: MemoryOptions): Effect.fn.Return<PromptDirectory> {
  const { artifactCapacity, capacity, timeToLive } = yield* limitsOf(options)
  return yield* make(
    yield* BoundedTxMap.make<PromptId, PromptOwner>({ capacity, timeToLive }),
    yield* BoundedTxMap.make<string, ArtifactRecord>({ capacity: artifactCapacity, timeToLive })
  )
})

const PersistedPrompt = Schema.Struct({
  promptId: PromptId,
  owner: PromptOwner,
  expiresAtMs: Schema.Finite
})

const PersistedArtifact = Schema.Struct({
  artifactKey: Schema.String,
  backendIds: Schema.NonEmptyArray(BackendId),
  // Not in an entry of 0.0.15 or before: a copy of that file replaces nothing.
  replaces: Schema.optional(Schema.Boolean),
  expiresAtMs: Schema.Finite
})

/**
 * Durable `PromptDirectory` backed by any `effect/persistence/KeyValueStore`
 * (filesystem, SQL, or memory) via `KeyValueStore.toSchemaStore`.
 *
 * It takes up what the store holds and has not expired, then answers from memory
 * as `memory` does. Changes are written in the background, in the order they
 * were made, and the last of them before the pool closes. An entry it cannot
 * read, such as a file that 0.0.3 stored with one backend, is removed.
 *
 * Provide the `KeyValueStore` around the pool, not to this effect: the store
 * must stay open as long as the pool is.
 *
 * Dies with `ComfyConnection.InvalidOption` when `capacity`,
 * `artifactCapacity`, or `ttl` is invalid.
 *
 * @since 0.0.13
 * @category constructors
 */
export const keyValueStore = (
  options?: KeyValueStoreOptions
): Effect.Effect<PromptDirectory, never, KeyValueStore.KeyValueStore | Scope.Scope> =>
  Effect.gen(function* () {
    const { artifactCapacity, capacity, timeToLive } = yield* limitsOf(options)
    const store = KeyValueStore.prefix(yield* KeyValueStore.KeyValueStore, options?.prefix ?? defaultKvsPrefix)
    const write = yield* PersistedTxMap.makeWriter
    return yield* make(
      yield* PersistedTxMap.make({
        label: "prompts",
        capacity,
        timeToLive,
        write,
        store: KeyValueStore.prefix(store, "p-"),
        schema: PersistedPrompt,
        nameOf: (promptId: PromptId) => promptId,
        stored: (promptId, owner: PromptOwner, expiresAtMs) => ({ promptId, owner, expiresAtMs }),
        restored: ({ owner, promptId }) => [promptId, owner]
      }),
      yield* PersistedTxMap.make({
        label: "files",
        capacity: artifactCapacity,
        timeToLive,
        write,
        store: KeyValueStore.prefix(store, "a-"),
        schema: PersistedArtifact,
        nameOf: (key: string) => key,
        stored: (key, { holders, replaces }: ArtifactRecord, expiresAtMs) => ({
          artifactKey: key,
          backendIds: holders,
          replaces,
          expiresAtMs
        }),
        restored: ({ artifactKey: key, backendIds, replaces = false }) => [
          key,
          { holders: backendIds, version: storedVersion, replaces }
        ]
      })
    )
  }).pipe((made) => Effect.flatMap(Layer.build(Digest.layerWebCrypto), (digest) => Effect.provide(made, digest)))

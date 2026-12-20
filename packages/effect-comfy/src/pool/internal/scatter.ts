/**
 * Bounded-concurrency fan-out and scatter-probe helpers for `MultiHost` and
 * `ClusterRpcs`.
 */
import { Array, Effect, HashMap, HashSet, Number, Option, Order, Ref, Result, Schema, Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import { ComfyRequestError, type ModelMetadataNotFound } from "../../ComfyError.ts"
import { filesOf, type HistoryEntry, type ImageRef, type ModelMetadata, type PromptId } from "../../ComfySchema.ts"
import type { ImageRequest } from "../../internal/files.ts"
import { isNotFound } from "../../internal/http.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { NoAvailableBackend, NoBackendReason, type UnknownBackend } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import {
  circuitErrorToNoAvailableBackend,
  executeWithCircuit,
  executeWithCircuitMapped,
  isCircuitBreakerError,
  openStream
} from "./circuit.ts"

/** Maximum number of backends probed or fanned out to concurrently. */
export const SCATTER_CONCURRENCY = 8

type BackendsService = ComfyBackends["Service"]
type DirectoryService = PromptDirectory["Service"]
type MaybeBreaker = Option.Option<CircuitBreaker.CircuitBreaker>

/** Typed error returned by per-backend circuit-guarded probes. */
export type ProbeError = ComfyRequestError | CircuitBreaker.CircuitBreakerError

/** Runs `f` with a scoped lease on `id`. */
export const withBackend = <A, E, R>(
  backends: BackendsService,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
) => Effect.scoped(Effect.flatMap(backends.get(id), (handle) => f(handle)))

/**
 * Runs `f` with a scoped lease on `id`, guarded by `breaker` (when present)
 * and mapping any `CircuitBreakerError` into `NoAvailableBackend`.
 *
 * Notice `backends.get(id)` runs *inside* `executeWithCircuitMapped` so an
 * already-open circuit fails fast without building a fresh `LayerMap` entry.
 */
export const withGuardedBackend = <A, E, R>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend, R> =>
  Effect.flatMap(backends.circuitKeyFor(id), (key) =>
    executeWithCircuitMapped(breaker, key, withBackend(backends, id, f))
  )

/**
 * Runs a single backend read through `breaker` using `backends.circuitKeyFor(id)`,
 * collapsing `UnknownBackend` to `Option.none()` while keeping `ComfyRequestError`
 * and `CircuitBreakerError` in the error channel.
 */
export const withCircuitBackend = <A>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, ComfyRequestError>
): Effect.Effect<Option.Option<A>, ProbeError> =>
  Effect.flatMap(backends.circuitKeyFor(id), (key) =>
    executeWithCircuit(breaker, key, withBackend(backends, id, f))
  ).pipe(
    Effect.asSome,
    Effect.catchTag("UnknownBackend", () => Effect.succeedNone)
  )

const isComfyRequestError = Schema.is(ComfyRequestError)

const toScatterFailure = (error: ProbeError): ComfyRequestError | NoAvailableBackend =>
  isCircuitBreakerError(error) ? circuitErrorToNoAvailableBackend(error) : error

const firstScatterFailure = (errors: Array.NonEmptyReadonlyArray<ProbeError>): ComfyRequestError | NoAvailableBackend =>
  Option.getOrElse(
    Array.findFirst(errors, (error) => isComfyRequestError(error)),
    () => toScatterFailure(errors[0])
  )

/** Records every output `ImageRef` of `entries` under `backendId` in `directory`. */
export const recordOutputs = (
  directory: DirectoryService,
  backendId: BackendId,
  entries: ReadonlyArray<HistoryEntry>
): Effect.Effect<void> =>
  Effect.forEach(
    entries,
    (entry) =>
      Effect.forEach(filesOf(entry.outputs), (ref) => directory.recordArtifact(ref, backendId), { discard: true }),
    { discard: true }
  )

const hasPromptInQueue = (
  queue: {
    readonly running: ReadonlyArray<{ readonly promptId: PromptId }>
    readonly pending: ReadonlyArray<{ readonly promptId: PromptId }>
  },
  promptId: PromptId
): boolean =>
  Array.some(queue.running, (entry) => entry.promptId === promptId) ||
  Array.some(queue.pending, (entry) => entry.promptId === promptId)

/**
 * Finds which backend owns `promptId`: checks `PromptDirectory` first, then
 * falls back to a bounded scatter-probe of `/queue` and `/history/{promptId}`.
 *
 * Fails with `ComfyRequestError` or `NoAvailableBackend` when every probed
 * backend failed to answer (or had an open circuit) and none reported the prompt.
 */
export const locatePrompt = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  promptId: PromptId,
  breaker: MaybeBreaker
): Effect.fn.Return<Option.Option<BackendId>, ComfyRequestError | NoAvailableBackend> {
  const cached = yield* directory.get(promptId)
  if (Option.isSome(cached) && (yield* backends.has(cached.value.backendId))) {
    return Option.some(cached.value.backendId)
  }

  const ids = yield* backends.ids
  if (!Array.isReadonlyArrayNonEmpty(ids)) {
    return Option.none()
  }

  const probes = yield* Effect.forEach(
    ids,
    (id) =>
      withCircuitBackend(backends, breaker, id, (handle) =>
        Effect.gen(function* () {
          const queue = yield* handle.procedures.GetQueue(undefined)
          if (hasPromptInQueue(queue, promptId)) {
            return Option.some({ id, history: Array.empty<HistoryEntry>() })
          }
          const history = yield* handle.procedures.GetHistory({ promptId })
          return Array.isReadonlyArrayNonEmpty(history)
            ? Option.some<{ readonly id: BackendId; readonly history: ReadonlyArray<HistoryEntry> }>({ id, history })
            : Option.none()
        })
      ).pipe(Effect.result),
    { concurrency: SCATTER_CONCURRENCY }
  )

  const [successes, errors] = Array.separate(probes)
  const answered = Array.getSomes(successes)
  const found = Array.findFirst(answered, (item) => item)
  if (Option.isSome(found)) {
    yield* directory.set(promptId, { backendId: found.value.id, uncertain: false })
    yield* recordOutputs(directory, found.value.id, found.value.history)
    return Option.some(found.value.id)
  }

  if (Array.isReadonlyArrayEmpty(answered) && Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* firstScatterFailure(errors)
  }
  return Option.none()
})

/**
 * Fetches `GetHistory({ promptId })` together with its owning `BackendId`,
 * checking `PromptDirectory` first and falling back to a bounded scatter-probe.
 */
export const locateHistoryWithBackend = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  promptId: PromptId,
  breaker: MaybeBreaker
): Effect.fn.Return<
  Option.Option<{ readonly backendId: BackendId; readonly entries: ReadonlyArray<HistoryEntry> }>,
  ComfyRequestError | NoAvailableBackend
> {
  const cached = yield* directory.get(promptId)
  let triedCached: Option.Option<BackendId> = Option.none()
  let cachedAnswered = false
  let cachedError: Option.Option<ProbeError> = Option.none()

  if (Option.isSome(cached) && (yield* backends.has(cached.value.backendId))) {
    triedCached = Option.some(cached.value.backendId)
    const attempt = yield* withCircuitBackend(backends, breaker, cached.value.backendId, (handle) =>
      handle.procedures.GetHistory({ promptId })
    ).pipe(Effect.result)
    if (Result.isSuccess(attempt) && Option.isSome(attempt.success)) {
      cachedAnswered = true
      const entries = attempt.success.value
      if (Array.isReadonlyArrayNonEmpty(entries)) {
        yield* recordOutputs(directory, cached.value.backendId, entries)
        return Option.some({ backendId: cached.value.backendId, entries })
      }
      if (!cached.value.uncertain) {
        return Option.none()
      }
    } else if (Result.isFailure(attempt)) {
      if (!cached.value.uncertain) {
        return yield* toScatterFailure(attempt.failure)
      }
      cachedError = Option.some(attempt.failure)
    }
  }

  const ids = Array.filter(yield* backends.ids, (id) => !Option.exists(triedCached, (seen) => seen === id))
  if (!Array.isReadonlyArrayNonEmpty(ids)) {
    return !cachedAnswered && Option.isSome(cachedError) ? yield* toScatterFailure(cachedError.value) : Option.none()
  }

  const probes = yield* Effect.forEach(
    ids,
    (id) =>
      withCircuitBackend(backends, breaker, id, (handle) =>
        Effect.map(handle.procedures.GetHistory({ promptId }), (entries) => ({ id, entries }))
      ).pipe(Effect.result),
    { concurrency: SCATTER_CONCURRENCY }
  )

  const [successes, errors] = Array.separate(probes)
  const answered = Array.getSomes(successes)
  const hit = Array.findFirst(answered, (item) => Array.isReadonlyArrayNonEmpty(item.entries))
  if (Option.isSome(hit)) {
    yield* directory.set(promptId, { backendId: hit.value.id, uncertain: false })
    yield* recordOutputs(directory, hit.value.id, hit.value.entries)
    return Option.some({ backendId: hit.value.id, entries: hit.value.entries })
  }

  const allErrors = Option.isSome(cachedError) ? [cachedError.value, ...errors] : errors
  if (!cachedAnswered && Array.isReadonlyArrayEmpty(answered) && Array.isReadonlyArrayNonEmpty(allErrors)) {
    return yield* firstScatterFailure(allErrors)
  }
  return Option.none()
})

/**
 * Fetches `GetHistory({ promptId })` from the owning backend, falling back to
 * a bounded scatter-probe on a directory miss.
 */
export const locateHistory = (
  backends: BackendsService,
  directory: DirectoryService,
  promptId: PromptId,
  breaker: MaybeBreaker
): Effect.Effect<ReadonlyArray<HistoryEntry>, ComfyRequestError | NoAvailableBackend> =>
  Effect.map(locateHistoryWithBackend(backends, directory, promptId, breaker), (found) =>
    Option.match(found, {
      onNone: () => Array.empty<HistoryEntry>(),
      onSome: ({ entries }) => entries
    })
  )

// The search `findImage` describes, with `probe` asking one backend for the
// file and giving `None` when that backend left the pool.
const findHolder = Effect.fnUntraced(function* <A>(
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRequest,
  probe: (id: BackendId) => Effect.Effect<Option.Option<A>, ProbeError>
): Effect.fn.Return<{ readonly backendId: BackendId; readonly value: A }, ComfyRequestError | NoAvailableBackend> {
  const artifact: ImageRef = { filename: ref.filename, subfolder: ref.subfolder, type: ref.type }
  const cached = yield* Effect.filter(yield* directory.locateArtifact(artifact), (id) => backends.has(id))
  const cachedErrors: Array<ProbeError> = []

  for (const id of cached) {
    const attempt = yield* Effect.result(probe(id))
    if (Result.isSuccess(attempt) && Option.isSome(attempt.success)) {
      return { backendId: id, value: attempt.success.value }
    }
    if (Result.isFailure(attempt)) {
      cachedErrors.push(attempt.failure)
    }
  }

  const remaining = Array.filter(yield* backends.ids, (id) => !Array.contains(cached, id))
  if (!Array.isReadonlyArrayNonEmpty(remaining)) {
    return Array.isReadonlyArrayNonEmpty(cachedErrors)
      ? yield* toScatterFailure(cachedErrors[0])
      : yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
  }

  // Probes are taken as they finish, up to the first backend that has the
  // file; the others are interrupted, so at most the probes in flight then
  // download it.
  const probes = yield* Stream.fromIterable(remaining).pipe(
    Stream.mapEffect(
      (id) => Effect.result(Effect.map(probe(id), (found) => Option.map(found, (value) => ({ id, value })))),
      {
        concurrency: SCATTER_CONCURRENCY,
        unordered: true
      }
    ),
    Stream.takeUntil((attempt) => Result.isSuccess(attempt) && Option.isSome(attempt.success)),
    Stream.runCollect
  )

  const [successes, errors] = Array.separate(probes)
  const hit = Array.findFirst(successes, (item) => item)
  if (Option.isSome(hit)) {
    yield* directory.recordArtifact(artifact, hit.value.id)
    return { backendId: hit.value.id, value: hit.value.value }
  }

  const allErrors = [...cachedErrors, ...errors]
  // Only surface 404 when NO backend failed with a transport/5xx error or open circuit.
  const nonNotFoundRequest = Array.findFirst(allErrors, (error) => !isCircuitBreakerError(error) && !isNotFound(error))
  if (Option.isSome(nonNotFoundRequest)) {
    return yield* toScatterFailure(nonNotFoundRequest.value)
  }
  const circuitFailure = Array.findFirst(allErrors, (error) => isCircuitBreakerError(error))
  if (Option.isSome(circuitFailure)) {
    return yield* toScatterFailure(circuitFailure.value)
  }
  if (Array.isReadonlyArrayNonEmpty(allErrors)) {
    return yield* toScatterFailure(allErrors[0])
  }
  return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/**
 * Finds the backend holding `ref` in `storage: "local"` mode, and downloads
 * it: tries the backends `PromptDirectory` records as holding it first, in
 * order, then a bounded scatter-probe across the remaining backends that
 * stops at the first one that has it, and records it. Fails with the 404 of
 * `/view` when no backend has it.
 */
export const findImage = (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRequest,
  breaker: MaybeBreaker
): Effect.Effect<
  { readonly backendId: BackendId; readonly bytes: Uint8Array },
  ComfyRequestError | NoAvailableBackend
> =>
  Effect.map(
    findHolder(backends, directory, ref, (id) =>
      withCircuitBackend(backends, breaker, id, (handle) => handle.procedures.GetImage(ref))
    ),
    ({ backendId, value }) => ({ backendId, bytes: value })
  )

/**
 * Streams `ref` in `storage: "local"` mode from the backend that holds it,
 * found as `findImage` finds it. Each backend asked is pulled up to its first
 * chunk (`openStream`), so one without the file answers its 404 before a
 * byte reaches the caller. The first to answer with the file is read; any
 * other that answers with it too has its request closed at once rather than
 * held while the winner is read.
 */
export const locateImageStream = (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRequest,
  breaker: MaybeBreaker
): Stream.Stream<Uint8Array, ComfyRequestError | UnknownBackend | NoAvailableBackend> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const claimed = yield* Ref.make(false)
      // Once a stream is open, nothing interrupts the probe before it is
      // claimed or closed, so no request is left open with no one to read it.
      const openAndClaim = (id: BackendId) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.flatMap(
            restore(
              openStream(
                scope,
                Stream.unwrap(Effect.map(backends.get(id), (handle) => handle.procedures.GetImageStream(ref)))
              )
            ),
            (opened) =>
              Effect.flatMap(Ref.getAndSet(claimed, true), (lost) =>
                lost ? Effect.as(opened.close, Option.none()) : Effect.succeedSome(opened.stream)
              )
          )
        )
      const probe = (id: BackendId) =>
        Effect.flatMap(backends.circuitKeyFor(id), (key) => executeWithCircuit(breaker, key, openAndClaim(id))).pipe(
          Effect.catchTag("UnknownBackend", () => Effect.succeedNone)
        )
      return (yield* findHolder(backends, directory, ref, (id) => probe(id))).value
    })
  )

// How much a `ModelMetadataNotFound` found, most first: the file without
// metadata, then the folder without the file.
const foundRank: Readonly<Record<ModelMetadataNotFound["missing"], number>> = { metadata: 0, file: 1, folder: 2 }

/**
 * Reads a model file's metadata from a backend that has the file. Each
 * backend keeps models of its own, whatever the pool's storage, so this asks
 * them all, at most `SCATTER_CONCURRENCY` at a time, up to the first that
 * answers with metadata. When none does, it fails with the request error or
 * open circuit that kept a backend from answering, if any (as `findImage`
 * does), and otherwise with the `ModelMetadataNotFound` that found the most.
 */
export const findModelMetadata = Effect.fnUntraced(function* (
  backends: BackendsService,
  model: { readonly folder: string; readonly filename: string },
  breaker: MaybeBreaker
): Effect.fn.Return<ModelMetadata, ModelMetadataNotFound | ComfyRequestError | NoAvailableBackend> {
  const ids = yield* backends.ids
  if (!Array.isReadonlyArrayNonEmpty(ids)) {
    return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
  }
  const probes = yield* Stream.fromIterable(ids).pipe(
    Stream.mapEffect(
      (id) =>
        withCircuitBackend(backends, breaker, id, (handle) =>
          handle.procedures.GetModelMetadata(model).pipe(
            Effect.map((metadata) => Result.succeed(metadata)),
            Effect.catchTag("ModelMetadataNotFound", (notFound) => Effect.succeed(Result.fail(notFound)))
          )
        ).pipe(Effect.result),
      { concurrency: SCATTER_CONCURRENCY, unordered: true }
    ),
    Stream.takeUntil(
      (probe) => Result.isSuccess(probe) && Option.exists(probe.success, (answer) => Result.isSuccess(answer))
    ),
    Stream.runCollect
  )

  const [answered, errors] = Array.separate(probes)
  const [found, notFound] = Array.separate(Array.getSomes(answered))
  if (Array.isReadonlyArrayNonEmpty(found)) {
    return found[0]
  }
  if (Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* firstScatterFailure(errors)
  }
  if (Array.isReadonlyArrayNonEmpty(notFound)) {
    return yield* Array.min(
      notFound,
      Order.mapInput(Number.Order, (error: ModelMetadataNotFound) => foundRank[error.missing])
    )
  }
  // Every backend left the pool while it was asked.
  return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/** Downloads `ref` in `storage: "local"` mode from whichever backend holds it (`findImage`). */
export const locateImage = (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRequest,
  breaker: MaybeBreaker
): Effect.Effect<Uint8Array, ComfyRequestError | NoAvailableBackend> =>
  Effect.map(findImage(backends, directory, ref, breaker), ({ bytes }) => bytes)

/**
 * Fans out a read across all registered backends with bounded concurrency.
 * Succeeds if at least one backend answers; fails with the first
 * `ComfyRequestError` or `NoAvailableBackend` when every backend fails or has
 * an open circuit.
 */
export const fanOutRead = Effect.fnUntraced(function* <A>(
  backends: BackendsService,
  run: (handle: BackendHandle) => Effect.Effect<A, ComfyRequestError>,
  breaker: MaybeBreaker
): Effect.fn.Return<
  ReadonlyArray<{ readonly id: BackendId; readonly value: A }>,
  ComfyRequestError | NoAvailableBackend
> {
  const ids = yield* backends.ids
  if (!Array.isReadonlyArrayNonEmpty(ids)) {
    return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
  }
  const results = yield* Effect.forEach(
    ids,
    (id) =>
      withCircuitBackend(backends, breaker, id, (handle) => Effect.map(run(handle), (value) => ({ id, value }))).pipe(
        Effect.result
      ),
    { concurrency: SCATTER_CONCURRENCY }
  )
  const [successes, errors] = Array.separate(results)
  const present = Array.getSomes(successes)
  if (Array.isReadonlyArrayNonEmpty(present)) {
    return present
  }
  if (Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* firstScatterFailure(errors)
  }
  return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/**
 * Partitions `promptIds` by their recorded owner in `PromptDirectory`, sending
 * owned ids to their owning backend and broadcasting unindexed ids across all
 * registered backends (for idempotent delete/cancel operations where ComfyUI
 * skips unknown ids).
 */
export const scatterByPromptIds = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  promptIds: ReadonlyArray<PromptId>,
  run: (handle: BackendHandle, ids: ReadonlyArray<PromptId>) => Effect.Effect<void, ComfyRequestError>,
  breaker: MaybeBreaker
): Effect.fn.Return<void, ComfyRequestError | NoAvailableBackend> {
  if (!Array.isReadonlyArrayNonEmpty(promptIds)) {
    return undefined
  }
  let owned = HashMap.empty<BackendId, ReadonlyArray<PromptId>>()
  const unindexed: Array<PromptId> = []

  for (const promptId of promptIds) {
    const owner = yield* directory.get(promptId)
    if (Option.isSome(owner) && (yield* backends.has(owner.value.backendId))) {
      const id = owner.value.backendId
      const existing = Option.getOrElse(HashMap.get(owned, id), () => Array.empty<PromptId>())
      owned = HashMap.set(owned, id, [...existing, promptId])
    } else {
      unindexed.push(promptId)
    }
  }

  const ownedBackends = HashSet.fromIterable(HashMap.keys(owned))
  let plan = owned
  if (Array.isReadonlyArrayNonEmpty(unindexed)) {
    const allIds = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(allIds)) {
      return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
    }
    for (const id of allIds) {
      const existing = Option.getOrElse(HashMap.get(plan, id), () => Array.empty<PromptId>())
      plan = HashMap.set(plan, id, Array.dedupe([...existing, ...unindexed]))
    }
  }

  const targets = Array.fromIterable(HashMap.entries(plan))
  const results = yield* Effect.forEach(
    targets,
    ([id, ids]) =>
      Effect.map(
        withCircuitBackend(backends, breaker, id, (handle) => run(handle, ids)).pipe(Effect.result),
        (result) => ({ isOwned: HashSet.has(ownedBackends, id), result })
      ),
    { concurrency: SCATTER_CONCURRENCY }
  )

  let anyAnswered = false
  const nonOwnedErrors: Array<ProbeError> = []
  for (const item of results) {
    if (Result.isFailure(item.result)) {
      if (item.isOwned) {
        return yield* toScatterFailure(item.result.failure)
      }
      nonOwnedErrors.push(item.result.failure)
    } else if (Option.isSome(item.result.success)) {
      anyAnswered = true
    }
  }
  if (!anyAnswered && Array.isReadonlyArrayNonEmpty(nonOwnedErrors)) {
    return yield* firstScatterFailure(nonOwnedErrors)
  }
  return undefined
})

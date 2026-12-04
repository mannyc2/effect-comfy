/**
 * Bounded-concurrency fan-out and scatter-probe helpers for `MultiHost`.
 */
import { Array, DateTime, Effect, HashMap, Option, Result } from "effect"
import type { ComfyRequestError } from "../../ComfyError.ts"
import { filesOf, type HistoryEntry, type ImageRef, type PromptId } from "../../ComfySchema.ts"
import { isNotFound } from "../../internal/http.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { NoAvailableBackend, NoBackendReason } from "../HostError.ts"
import type { BackendId } from "../HostSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"

/** Maximum number of backends probed or fanned out to concurrently. */
export const SCATTER_CONCURRENCY = 8

type BackendsService = ComfyBackends["Service"]
type DirectoryService = PromptDirectory["Service"]

/** Runs `f` with a scoped lease on `id`. */
export const withBackend = <A, E, R>(
  backends: BackendsService,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
) => Effect.scoped(Effect.flatMap(backends.get(id), (handle) => f(handle)))

const recordOutputs = (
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
 * Fails with `ComfyRequestError` only when every probed backend failed to
 * answer and none reported the prompt.
 */
export const locatePrompt = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  promptId: PromptId
): Effect.fn.Return<Option.Option<BackendId>, ComfyRequestError> {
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
      withBackend(backends, id, (handle) =>
        Effect.gen(function* () {
          const queue = yield* handle.procedures.GetQueue(undefined)
          if (hasPromptInQueue(queue, promptId)) {
            return Option.some({ id, history: [] as ReadonlyArray<HistoryEntry> })
          }
          const history = yield* handle.procedures.GetHistory({ promptId })
          return Array.isReadonlyArrayNonEmpty(history) ? Option.some({ id, history }) : Option.none()
        })
      ).pipe(
        Effect.catchTag("UnknownBackend", () => Effect.succeedNone),
        Effect.result
      ),
    { concurrency: SCATTER_CONCURRENCY }
  )

  const [successes, errors] = Array.separate(probes)
  const found = Array.findFirst(Array.getSomes(successes), () => true)
  if (Option.isSome(found)) {
    const recordedAt = yield* DateTime.now
    yield* directory.set(promptId, { backendId: found.value.id, uncertain: false, recordedAt })
    yield* recordOutputs(directory, found.value.id, found.value.history)
    return Option.some(found.value.id)
  }

  if (Array.isReadonlyArrayEmpty(successes) && Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* errors[0]
  }
  return Option.none()
})

/**
 * Fetches `GetHistory({ promptId })` from the owning backend, falling back to
 * a bounded scatter-probe on a directory miss.
 */
export const locateHistory = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  promptId: PromptId
): Effect.fn.Return<ReadonlyArray<HistoryEntry>, ComfyRequestError> {
  const cached = yield* directory.get(promptId)
  if (Option.isSome(cached) && (yield* backends.has(cached.value.backendId))) {
    const entries = yield* withBackend(backends, cached.value.backendId, (handle) =>
      handle.procedures.GetHistory({ promptId })
    ).pipe(Effect.catchTag("UnknownBackend", () => Effect.succeed([] as ReadonlyArray<HistoryEntry>)))
    if (Array.isReadonlyArrayNonEmpty(entries)) {
      yield* recordOutputs(directory, cached.value.backendId, entries)
      return entries
    }
  }

  const cachedId = Option.map(cached, (owner) => owner.backendId)
  const ids = Array.filter(yield* backends.ids, (id) => !Option.exists(cachedId, (seen) => seen === id))
  if (!Array.isReadonlyArrayNonEmpty(ids)) {
    return []
  }

  const probes = yield* Effect.forEach(
    ids,
    (id) =>
      withBackend(backends, id, (handle) =>
        Effect.map(handle.procedures.GetHistory({ promptId }), (entries) => ({ id, entries }))
      ).pipe(
        Effect.catchTag("UnknownBackend", () => Effect.succeed({ id, entries: [] as ReadonlyArray<HistoryEntry> })),
        Effect.result
      ),
    { concurrency: SCATTER_CONCURRENCY }
  )

  const [successes, errors] = Array.separate(probes)
  const hit = Array.findFirst(successes, (item) => Array.isReadonlyArrayNonEmpty(item.entries))
  if (Option.isSome(hit)) {
    const recordedAt = yield* DateTime.now
    yield* directory.set(promptId, { backendId: hit.value.id, uncertain: false, recordedAt })
    yield* recordOutputs(directory, hit.value.id, hit.value.entries)
    return hit.value.entries
  }

  if (Array.isReadonlyArrayEmpty(successes) && Option.isNone(cached) && Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* errors[0]
  }
  return []
})

/**
 * Downloads `ref` in `storage: "local"` mode: tries `PromptDirectory`'s
 * recorded artifact owner first, then falls back to a bounded scatter-probe
 * across the remaining backends.
 */
export const locateImage = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRef
): Effect.fn.Return<Uint8Array, ComfyRequestError | NoAvailableBackend> {
  const cached = yield* directory.locateArtifact(ref)
  let triedCached: Option.Option<BackendId> = Option.none()
  let cachedError: Option.Option<ComfyRequestError> = Option.none()

  if (Option.isSome(cached) && (yield* backends.has(cached.value))) {
    triedCached = cached
    const attempt = yield* Effect.result(
      withBackend(backends, cached.value, (handle) => handle.procedures.GetImage(ref)).pipe(
        Effect.catchTag("UnknownBackend", () => Effect.succeed(Option.none<Uint8Array>())),
        Effect.map((value) => (value instanceof Uint8Array ? Option.some(value) : value))
      )
    )
    if (Result.isSuccess(attempt) && Option.isSome(attempt.success)) {
      return attempt.success.value
    }
    if (Result.isFailure(attempt)) {
      cachedError = Option.some(attempt.failure)
      if (!isNotFound(attempt.failure)) {
        // Still try other backends in case the cached backend is down.
      }
    }
  }

  const remaining = Array.filter(yield* backends.ids, (id) => !Option.exists(triedCached, (seen) => seen === id))
  if (!Array.isReadonlyArrayNonEmpty(remaining)) {
    return Option.isSome(cachedError)
      ? yield* cachedError.value
      : yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
  }

  const probes = yield* Effect.forEach(
    remaining,
    (id) =>
      withBackend(backends, id, (handle) =>
        Effect.map(handle.procedures.GetImage(ref), (bytes) => ({ id, bytes }))
      ).pipe(
        Effect.catchTag("UnknownBackend", () =>
          Effect.succeed(Option.none<{ readonly id: BackendId; readonly bytes: Uint8Array }>())
        ),
        Effect.map((value) => (Option.isOption(value) ? value : Option.some(value))),
        Effect.result
      ),
    { concurrency: SCATTER_CONCURRENCY }
  )

  const [successes, errors] = Array.separate(probes)
  const hit = Array.findFirst(Array.getSomes(successes), () => true)
  if (Option.isSome(hit)) {
    yield* directory.recordArtifact(ref, hit.value.id)
    return hit.value.bytes
  }

  const allErrors = Option.isSome(cachedError) ? [cachedError.value, ...errors] : errors
  const notFound = Array.findFirst(allErrors, (error) => isNotFound(error))
  if (Option.isSome(notFound)) {
    return yield* notFound.value
  }
  if (Array.isReadonlyArrayNonEmpty(allErrors)) {
    return yield* allErrors[0]
  }
  return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.AllUnhealthy.make({}) })
})

/**
 * Fans out a read across all registered backends with bounded concurrency.
 * Succeeds if at least one backend answers; fails with the first
 * `ComfyRequestError` when every backend fails, or `NoAvailableBackend` when
 * the pool is empty.
 */
export const fanOutRead = Effect.fnUntraced(function* <A>(
  backends: BackendsService,
  run: (handle: BackendHandle) => Effect.Effect<A, ComfyRequestError>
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
      withBackend(backends, id, (handle) => Effect.map(run(handle), (value) => ({ id, value }))).pipe(
        Effect.catchTag("UnknownBackend", () =>
          Effect.succeed(Option.none<{ readonly id: BackendId; readonly value: A }>())
        ),
        Effect.map((value) => (Option.isOption(value) ? value : Option.some(value))),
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
    return yield* errors[0]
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
  run: (handle: BackendHandle, ids: ReadonlyArray<PromptId>) => Effect.Effect<void, ComfyRequestError>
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
      const existing = Option.getOrElse(HashMap.get(owned, id), () => [] as ReadonlyArray<PromptId>)
      owned = HashMap.set(owned, id, [...existing, promptId])
    } else {
      unindexed.push(promptId)
    }
  }

  let plan = owned
  if (Array.isReadonlyArrayNonEmpty(unindexed)) {
    const allIds = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(allIds)) {
      return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
    }
    for (const id of allIds) {
      const existing = Option.getOrElse(HashMap.get(plan, id), () => [] as ReadonlyArray<PromptId>)
      plan = HashMap.set(plan, id, Array.dedupe([...existing, ...unindexed]))
    }
  }

  const targets = Array.fromIterable(HashMap.entries(plan))
  if (!Array.isReadonlyArrayNonEmpty(targets)) {
    return undefined
  }

  const results = yield* Effect.forEach(
    targets,
    ([id, ids]) =>
      withBackend(backends, id, (handle) => run(handle, ids)).pipe(
        Effect.catchTag("UnknownBackend", () => Effect.void),
        Effect.result
      ),
    { concurrency: SCATTER_CONCURRENCY }
  )
  const [successes, errors] = Array.separate(results)
  if (Array.isReadonlyArrayEmpty(successes) && Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* errors[0]
  }
  return undefined
})

/**
 * Dispatches all 28 `ComfyRpcs` procedures across a `ComfyBackends` pool
 * according to `HostGuards.RoutingContext`, `PromptDirectory`, and `StorageMode`.
 */
import {
  Array,
  DateTime,
  Effect,
  HashMap,
  HashSet,
  Latch,
  Option,
  Order,
  Predicate,
  Record,
  Ref,
  type Scope,
  Stream,
  String
} from "effect"
import type { Reactivity } from "effect/reactivity"
import type { Rpc } from "effect/rpc"
import { type ComfyRequestError, PromptNotFound } from "../../ComfyError.ts"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import { ReactivityKeys } from "../../ComfyRpcs.ts"
import {
  filesOf,
  GalleryEntry,
  type HistoryEntry,
  type PromptId,
  type Queue,
  RunEvent,
  TemplateSource
} from "../../ComfySchema.ts"
import { makeReactivity } from "../../internal/operations.ts"
import * as Wire from "../../internal/wire.ts"
import type { ObjectInfo } from "../../workflow/NodeSpec.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, type UnknownBackend } from "../HostError.ts"
import { RoutingContext, type RoutingMetadata } from "../HostGuards.ts"
import type { BackendId, StorageMode } from "../HostSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import {
  fanOutRead,
  locateHistory,
  locateImage,
  locatePrompt,
  SCATTER_CONCURRENCY,
  scatterByPromptIds,
  withBackend
} from "./scatter.ts"

/** Dispatch configuration derived from `MultiHost.Options`. */
export interface DispatchOptions {
  readonly storage: StorageMode
  readonly userdataBackend: BackendId | "shared" | undefined
}

const isPreQueueFailure = (error: unknown): boolean =>
  Predicate.isTagged(error, "PromptValidationError") ||
  Predicate.isTagged(error, "TemplateInvalid") ||
  Predicate.isTagged(error, "ConversionFailed") ||
  Predicate.isTagged(error, "WorkflowNotFound")

const galleryKey = (entry: GalleryEntry): string =>
  GalleryEntry.match(entry, {
    Builtin: ({ name }) => `b\0${name}`,
    Custom: ({ module, name }) => `c\0${module}\0${name}`
  })

const byGalleryKey: Order.Order<GalleryEntry> = Order.mapInput(String.Order, (entry) => galleryKey(entry))

const dedupeGallery = (entries: ReadonlyArray<GalleryEntry>): ReadonlyArray<GalleryEntry> => {
  let seen = HashMap.empty<string, GalleryEntry>()
  for (const entry of entries) {
    const key = galleryKey(entry)
    if (!HashMap.has(seen, key)) {
      seen = HashMap.set(seen, key, entry)
    }
  }
  return Array.sort(Array.fromIterable(HashMap.values(seen)), byGalleryKey)
}

const byBackendIdEntry: Order.Order<readonly [BackendId, Queue]> = Order.mapInput(String.Order, ([id]) => id)

const mergeQueues = (queues: ReadonlyArray<Queue>): Queue => ({
  running: Array.flatMap(queues, (queue) => queue.running),
  pending: Array.flatMap(queues, (queue) => queue.pending)
})

const mergeQueueMap = (map: HashMap.HashMap<BackendId, Queue>): Queue =>
  mergeQueues(Array.map(Array.sort(Array.fromIterable(HashMap.entries(map)), byBackendIdEntry), ([, queue]) => queue))

// Merges history from multiple backends without starving earlier backends when
// `maxItems` is set: round-robins from the tail (newest) of each backend and
// reverses back to oldest-first order.
const mergeHistory = (
  perBackend: ReadonlyArray<ReadonlyArray<HistoryEntry>>,
  maxItems?: number
): ReadonlyArray<HistoryEntry> => {
  let seen = HashSet.empty<PromptId>()
  if (maxItems === undefined) {
    const ordered: Array<HistoryEntry> = []
    for (const entries of perBackend) {
      for (const entry of entries) {
        if (!HashSet.has(seen, entry.promptId)) {
          seen = HashSet.add(seen, entry.promptId)
          ordered.push(entry)
        }
      }
    }
    return ordered
  }
  if (maxItems <= 0) {
    return []
  }
  const buckets = Array.map(perBackend, (entries) => ({ entries, cursor: entries.length - 1 }))
  const picked: Array<HistoryEntry> = []
  let progressed = true
  while (picked.length < maxItems && progressed) {
    progressed = false
    for (const bucket of buckets) {
      while (bucket.cursor >= 0) {
        const entry = Array.get(bucket.entries, bucket.cursor)
        bucket.cursor -= 1
        if (Option.isSome(entry) && !HashSet.has(seen, entry.value.promptId)) {
          seen = HashSet.add(seen, entry.value.promptId)
          picked.push(entry.value)
          progressed = true
          break
        }
      }
      if (picked.length >= maxItems) {
        break
      }
    }
  }
  return Array.reverse(picked)
}

interface StreamHealth {
  readonly live: number
  readonly failed: number
  readonly firstError: Option.Option<ComfyRequestError>
}

const recordStreamDrop = (healthRef: Ref.Ref<StreamHealth>): Stream.Stream<never, ComfyRequestError> =>
  Stream.unwrap(
    Ref.updateAndGet(healthRef, (state) => ({ ...state, live: state.live - 1 })).pipe(
      Effect.map((state) =>
        state.failed > 0 && state.failed >= state.live && Option.isSome(state.firstError)
          ? Stream.fail(state.firstError.value)
          : Stream.empty
      )
    )
  )

const recordStreamError = (
  healthRef: Ref.Ref<StreamHealth>,
  error: ComfyRequestError
): Effect.Effect<Option.Option<ComfyRequestError>> =>
  Ref.updateAndGet(healthRef, (state) => ({
    ...state,
    failed: state.failed + 1,
    firstError: Option.orElse(state.firstError, () => Option.some(error))
  })).pipe(
    Effect.map((state) =>
      state.failed >= state.live ? Option.some(Option.getOrElse(state.firstError, () => error)) : Option.none()
    )
  )

interface WriteClaim {
  readonly backendId: BackendId
  readonly existing: boolean
  readonly preserveExistingOwner: boolean
}

/**
 * Builds the 28 `MultiHostRpcs` handler functions routing every procedure
 * across `backends` and `directory`.
 */
export const makeHandlers = Effect.fnUntraced(function* (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  reactivity: Option.Option<Reactivity.Reactivity>,
  options: DispatchOptions
) {
  const { invalidate, mutates } = makeReactivity(reactivity)

  // Singleflight gate per `promptId` while its initial `POST /prompt` is in
  // flight so concurrent duplicate `QueuePrompt` / `Run` / `RunTemplate` calls
  // wait for queueing to complete instead of racing duplicate posts to ComfyUI.
  const pendingQueue = yield* Ref.make(HashMap.empty<PromptId, Latch.Latch>())

  const enterQueue = (promptId: PromptId): Effect.Effect<{ readonly leader: boolean; readonly latch: Latch.Latch }> =>
    Ref.modify(
      pendingQueue,
      (
        map
      ): readonly [
        { readonly leader: boolean; readonly latch: Latch.Latch },
        HashMap.HashMap<PromptId, Latch.Latch>
      ] => {
        const existing = HashMap.get(map, promptId)
        if (Option.isSome(existing)) {
          return [{ leader: false, latch: existing.value }, map]
        }
        const latch = Latch.makeUnsafe(false)
        return [{ leader: true, latch }, HashMap.set(map, promptId, latch)]
      }
    )

  const releaseQueueGate = (promptId: PromptId, latch: Latch.Latch): Effect.Effect<void> =>
    Effect.andThen(
      Ref.update(pendingQueue, (map) =>
        Option.exists(HashMap.get(map, promptId), (current) => current === latch) ? HashMap.remove(map, promptId) : map
      ),
      latch.open
    )

  // Acquires the singleflight gate inside `Effect.acquireRelease` so an
  // interruption right after `enterQueue` can never leak a closed latch.
  const acquireQueueGate = (promptId: PromptId | undefined): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> => {
    if (promptId === undefined) {
      return Effect.succeed(Effect.void)
    }
    const release = (gate: Option.Option<Latch.Latch>): Effect.Effect<void> =>
      Option.match(gate, {
        onNone: () => Effect.void,
        onSome: (latch) => releaseQueueGate(promptId, latch)
      })
    return Effect.map(
      Effect.acquireRelease(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            while (true) {
              const owner = yield* restore(directory.get(promptId))
              if (Option.isSome(owner) && !owner.value.uncertain) {
                return Option.none<Latch.Latch>()
              }
              const gate = yield* enterQueue(promptId)
              if (gate.leader) {
                return Option.some(gate.latch)
              }
              yield* restore(gate.latch.await)
            }
          })
        ),
        (gate) => release(gate)
      ),
      (gate) => release(gate)
    )
  }

  const indexQueue = Effect.fnUntraced(function* (id: BackendId, queue: Queue) {
    const entries = [...queue.running, ...queue.pending]
    if (!Array.isReadonlyArrayNonEmpty(entries)) {
      return
    }
    const recordedAt = yield* DateTime.now
    yield* Effect.forEach(
      entries,
      (entry) => directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
      { discard: true }
    )
  })

  const indexHistoryEntries = (
    id: BackendId,
    entries: ReadonlyArray<HistoryEntry>,
    recordedAt: DateTime.Utc
  ): Effect.Effect<void> =>
    Effect.forEach(
      entries,
      (entry) =>
        Effect.andThen(
          directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
          Effect.forEach(filesOf(entry.outputs), (ref) => directory.recordArtifact(ref, id), { discard: true })
        ),
      { discard: true }
    )

  const recordRunEvent = (
    backendId: BackendId,
    event: RunEvent,
    preserveExistingOwner = false
  ): Effect.Effect<void> => {
    if (RunEvent.guards.Queued(event)) {
      return Effect.flatMap(DateTime.now, (recordedAt) =>
        Effect.andThen(
          preserveExistingOwner
            ? Effect.void
            : directory.set(event.promptId, { backendId, uncertain: false, recordedAt }),
          invalidate([ReactivityKeys.queue])
        )
      )
    }
    if (RunEvent.guards.Executed(event)) {
      return Effect.forEach(
        filesOf({ [event.node]: event.output }),
        (ref) => directory.recordArtifact(ref, backendId),
        { discard: true }
      )
    }
    if (RunEvent.guards.Succeeded(event)) {
      return Effect.forEach(filesOf(event.outputs), (ref) => directory.recordArtifact(ref, backendId), {
        discard: true
      })
    }
    return Effect.void
  }

  const singleOrRequire = Effect.fnUntraced(function* (
    procedure: string,
    ctx: RoutingMetadata
  ): Effect.fn.Return<BackendId, BackendRequired | NoAvailableBackend> {
    if (Option.isSome(ctx.backendId)) {
      return ctx.backendId.value
    }
    const ids = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(ids)) {
      return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
    }
    if (ids.length === 1) {
      return ids[0]
    }
    return yield* new BackendRequired({ procedure, availableBackends: ids })
  })

  const runSingle = <A, E>(
    procedure: string,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | UnknownBackend | BackendRequired | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      const id = yield* singleOrRequire(procedure, ctx)
      return yield* withBackend(backends, id, (handle) => run(handle))
    })

  const fanOutMerged = <A>(
    run: (handle: BackendHandle) => Effect.Effect<A, ComfyRequestError>,
    merge: (results: ReadonlyArray<{ readonly id: BackendId; readonly value: A }>) => A
  ): Effect.Effect<A, ComfyRequestError | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        return yield* withBackend(backends, ctx.backendId.value, (handle) => run(handle))
      }
      const ids = yield* backends.ids
      if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
        return yield* withBackend(backends, ids[0], (handle) => run(handle))
      }
      const all = yield* fanOutRead(backends, (handle) => run(handle))
      return merge(all)
    })

  const dispatchByPromptIds = (
    promptIds: ReadonlyArray<PromptId>,
    run: (handle: BackendHandle, ids: ReadonlyArray<PromptId>) => Effect.Effect<void, ComfyRequestError>
  ): Effect.Effect<void, ComfyRequestError | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        yield* withBackend(backends, ctx.backendId.value, (handle) => run(handle, promptIds))
        return
      }
      yield* scatterByPromptIds(backends, directory, promptIds, (handle, batch) => run(handle, batch))
    })

  const resolveUserdata = Effect.fnUntraced(function* (
    procedure: string,
    ctx: RoutingMetadata
  ): Effect.fn.Return<BackendId, BackendRequired | NoAvailableBackend, Scope.Scope> {
    if (Option.isSome(ctx.backendId)) {
      return ctx.backendId.value
    }
    const ids = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(ids)) {
      return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
    }
    if (ids.length === 1) {
      return ids[0]
    }
    if (
      options.userdataBackend === "shared" ||
      (options.userdataBackend === undefined && options.storage === "shared")
    ) {
      return yield* backends.acquireEligible({ requiredTags: ctx.tags })
    }
    if (options.userdataBackend !== undefined) {
      return options.userdataBackend
    }
    return yield* new BackendRequired({ procedure, availableBackends: ids })
  })

  const runUserdata = <A, E>(
    procedure: string,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | UnknownBackend | BackendRequired | NoAvailableBackend, RoutingContext> =>
    Effect.scoped(
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const id = yield* resolveUserdata(procedure, ctx)
        return yield* withBackend(backends, id, (handle) => run(handle))
      })
    )

  // Resolves an explicit target backend for a `Saved` template in `local`
  // storage without claiming an extra in-flight slot.
  const resolveSavedTemplateFallback = Effect.fnUntraced(function* (
    ctx: RoutingMetadata
  ): Effect.fn.Return<BackendId | undefined, BackendRequired | NoAvailableBackend> {
    if (Option.isSome(ctx.backendId) || options.storage === "shared" || options.userdataBackend === "shared") {
      return undefined
    }
    const ids = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(ids)) {
      return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
    }
    if (ids.length === 1) {
      return ids[0]
    }
    if (options.userdataBackend !== undefined) {
      return options.userdataBackend
    }
    return yield* new BackendRequired({ procedure: "RunTemplate", availableBackends: ids })
  })

  const claimTargetedWithPromptId = Effect.fnUntraced(function* (
    targetId: BackendId,
    promptId: PromptId,
    explicit: boolean
  ): Effect.fn.Return<WriteClaim, UnknownBackend | NoAvailableBackend, Scope.Scope> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = yield* directory.getOrReserve(promptId, Effect.succeed(targetId))
      if (!res.existing) {
        yield* backends.reserve(targetId).pipe(Effect.tapError(() => directory.release(promptId, targetId)))
        return { backendId: targetId, existing: false, preserveExistingOwner: false }
      }
      if (res.backendId === targetId) {
        return { backendId: targetId, existing: true, preserveExistingOwner: false }
      }
      if (!(yield* backends.has(res.backendId))) {
        yield* directory.evict(promptId, res.backendId)
        continue
      }
      if (!explicit) {
        return { backendId: res.backendId, existing: true, preserveExistingOwner: false }
      }
      // Explicit pin to a different backend while `promptId` is already owned
      // on another live backend: honor the pin without clobbering the owner.
      yield* backends.reserve(targetId)
      return { backendId: targetId, existing: true, preserveExistingOwner: true }
    }
    yield* backends.reserve(targetId)
    return { backendId: targetId, existing: true, preserveExistingOwner: true }
  })

  // Resolves the target backend and acquires its in-flight slot + prompt
  // reservation atomically when `promptId` is given.
  const claimWriteTarget = Effect.fnUntraced(function* (
    ctx: RoutingMetadata,
    promptId: PromptId | undefined,
    fallbackBackend?: BackendId
  ): Effect.fn.Return<WriteClaim, UnknownBackend | NoAvailableBackend, Scope.Scope> {
    if (Option.isSome(ctx.backendId)) {
      const id = ctx.backendId.value
      if (promptId !== undefined) {
        return yield* claimTargetedWithPromptId(id, promptId, true)
      }
      yield* backends.reserve(id)
      return { backendId: id, existing: false, preserveExistingOwner: false }
    }

    if (fallbackBackend !== undefined) {
      if (promptId !== undefined) {
        return yield* claimTargetedWithPromptId(fallbackBackend, promptId, false)
      }
      yield* backends.reserve(fallbackBackend)
      return { backendId: fallbackBackend, existing: false, preserveExistingOwner: false }
    }

    if (promptId === undefined) {
      const backendId = yield* backends.acquireEligible({ requiredTags: ctx.tags })
      return { backendId, existing: false, preserveExistingOwner: false }
    }

    const first = yield* backends.reserveWith((select) =>
      directory.getOrReserve(promptId, select({ requiredTags: ctx.tags }))
    )
    if (!first.existing || (yield* backends.has(first.backendId))) {
      return { ...first, preserveExistingOwner: false }
    }
    // Recorded backend is no longer in the pool; evict and re-select.
    yield* directory.evict(promptId, first.backendId)
    const retried = yield* backends.reserveWith((select) =>
      directory.getOrReserve(promptId, select({ requiredTags: ctx.tags }))
    )
    return { ...retried, preserveExistingOwner: false }
  })

  const runStream = <E>(
    promptId: PromptId | undefined,
    start: (handle: BackendHandle) => Stream.Stream<RunEvent, E>,
    fallbackBackend?: BackendId
  ): Stream.Stream<RunEvent, E | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const openGate = yield* acquireQueueGate(promptId)
        const { backendId, existing, preserveExistingOwner } = yield* claimWriteTarget(ctx, promptId, fallbackBackend)
        const handle = yield* backends.get(backendId)
        const queued = yield* Ref.make(false)

        return start(handle).pipe(
          Stream.tap((event) =>
            Effect.gen(function* () {
              yield* recordRunEvent(backendId, event, preserveExistingOwner)
              if (RunEvent.guards.Queued(event)) {
                yield* Ref.set(queued, true)
                yield* openGate
              }
            })
          ),
          Stream.tapError((error) =>
            Effect.gen(function* () {
              if (promptId !== undefined && !existing && !(yield* Ref.get(queued)) && isPreQueueFailure(error)) {
                yield* directory.release(promptId, backendId)
              }
            })
          ),
          Stream.ensuring(Effect.andThen(openGate, invalidate([ReactivityKeys.queue, ReactivityKeys.history])))
        )
      })
    )

  const mergedQueueStatus: Stream.Stream<Queue, ComfyRequestError | NoAvailableBackend> = Stream.unwrap(
    Effect.gen(function* () {
      const ids = yield* backends.ids
      if (!Array.isReadonlyArrayNonEmpty(ids)) {
        return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
      }
      if (ids.length === 1) {
        const handle = yield* backends
          .get(ids[0])
          .pipe(
            Effect.catchTag("UnknownBackend", () =>
              Effect.fail(new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) }))
            )
          )
        return handle.procedures.QueueStatus(undefined)
      }
      const latest = yield* Ref.make(HashMap.empty<BackendId, Queue>())
      const healthRef = yield* Ref.make<StreamHealth>({ live: ids.length, failed: 0, firstError: Option.none() })
      const streams = Array.map(ids, (id) =>
        Stream.unwrap(
          backends.get(id).pipe(
            Effect.map((handle) =>
              handle.procedures.QueueStatus(undefined).pipe(
                Stream.mapEffect((queue) =>
                  Ref.updateAndGet(latest, (map) => HashMap.set(map, id, queue)).pipe(
                    Effect.map((map) => mergeQueueMap(map))
                  )
                ),
                Stream.catchTag("ComfyRequestError", (error) =>
                  Stream.unwrap(
                    Effect.gen(function* () {
                      const hadEntry = yield* Ref.modify(latest, (map) => [
                        HashMap.has(map, id),
                        HashMap.remove(map, id)
                      ])
                      const terminal = yield* recordStreamError(healthRef, error)
                      if (Option.isSome(terminal)) {
                        return Stream.fail(terminal.value)
                      }
                      return hadEntry ? Stream.make(mergeQueueMap(yield* Ref.get(latest))) : Stream.empty
                    })
                  )
                )
              )
            ),
            Effect.catchTag("UnknownBackend", () => Effect.succeed(recordStreamDrop(healthRef)))
          )
        )
      )
      return Stream.mergeAll(streams, { concurrency: streams.length }).pipe(Stream.changesWith(Wire.sameQueue))
    })
  )

  return {
    GetSystemStats: () => runSingle("GetSystemStats", (handle) => handle.procedures.GetSystemStats(undefined)),

    GetObjectInfo: ({ nodeClass }: { readonly nodeClass?: string | undefined }) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          return yield* withBackend(backends, ctx.backendId.value, (handle) =>
            handle.procedures.GetObjectInfo({ nodeClass })
          )
        }
        const id = yield* Effect.scoped(backends.acquireEligible({ requiredTags: ctx.tags }))
        const primary = yield* withBackend(backends, id, (handle) => handle.procedures.GetObjectInfo({ nodeClass }))
        if (nodeClass === undefined || !Record.isEmptyReadonlyRecord(primary)) {
          return primary
        }
        // On heterogeneous fleets, fall back to other backends if the first
        // backend does not define the requested nodeClass.
        const others = Array.filter(yield* backends.ids, (other) => other !== id)
        if (!Array.isReadonlyArrayNonEmpty(others)) {
          return primary
        }
        const results = yield* Effect.forEach(
          others,
          (other) =>
            withBackend(backends, other, (handle) => handle.procedures.GetObjectInfo({ nodeClass })).pipe(
              Effect.catchTags({
                UnknownBackend: () => Effect.succeed<ObjectInfo>({}),
                ComfyRequestError: () => Effect.succeed<ObjectInfo>({})
              })
            ),
          { concurrency: SCATTER_CONCURRENCY }
        )
        return Option.getOrElse(
          Array.findFirst(results, (info) => !Record.isEmptyReadonlyRecord(info)),
          () => primary
        )
      }),

    ListModelFolders: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListModelFolders(undefined),
        (all) => Array.sort(Array.dedupe(Array.flatMap(all, (item) => item.value)), String.Order)
      ),

    ListModels: ({ folder }: { readonly folder: string }) =>
      fanOutMerged(
        (handle) => handle.procedures.ListModels({ folder }),
        (all) => Array.sort(Array.dedupe(Array.flatMap(all, (item) => item.value)), String.Order)
      ),

    ListEmbeddings: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListEmbeddings(undefined),
        (all) => Array.sort(Array.dedupe(Array.flatMap(all, (item) => item.value)), String.Order)
      ),

    QueuePrompt: (queueing: Rpc.Payload<typeof ComfyRpcs.QueuePrompt>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const openGate = yield* acquireQueueGate(queueing.promptId)
          const { backendId, existing, preserveExistingOwner } = yield* claimWriteTarget(ctx, queueing.promptId)
          const handle = yield* backends.get(backendId)
          const queued = yield* handle.procedures
            .QueuePrompt(queueing)
            .pipe(
              Effect.tapError((error) =>
                queueing.promptId !== undefined && !existing && isPreQueueFailure(error)
                  ? directory.release(queueing.promptId, backendId)
                  : Effect.void
              )
            )
          if (!preserveExistingOwner) {
            const recordedAt = yield* DateTime.now
            yield* directory.set(queued.promptId, { backendId, uncertain: false, recordedAt })
          }
          yield* openGate
          return queued
        })
      ).pipe(mutates([ReactivityKeys.queue])),

    GetQueue: () =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          const queue = yield* withBackend(backends, id, (handle) => handle.procedures.GetQueue(undefined))
          yield* indexQueue(id, queue)
          return queue
        }
        const ids = yield* backends.ids
        if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
          const queue = yield* withBackend(backends, ids[0], (handle) => handle.procedures.GetQueue(undefined))
          yield* indexQueue(ids[0], queue)
          return queue
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetQueue(undefined))
        yield* Effect.forEach(all, ({ id, value }) => indexQueue(id, value), { discard: true })
        return mergeQueues(Array.map(all, (item) => item.value))
      }),

    CancelQueued: ({ promptIds }: { readonly promptIds: ReadonlyArray<PromptId> }) =>
      dispatchByPromptIds(promptIds, (handle, batch) => handle.procedures.CancelQueued({ promptIds: batch })).pipe(
        mutates([ReactivityKeys.queue])
      ),

    ClearQueue: () =>
      runSingle("ClearQueue", (handle) => handle.procedures.ClearQueue(undefined)).pipe(
        mutates([ReactivityKeys.queue])
      ),

    Interrupt: ({ promptId }: { readonly promptId?: PromptId | undefined }) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          yield* withBackend(backends, ctx.backendId.value, (handle) => handle.procedures.Interrupt({ promptId }))
          return
        }
        if (promptId === undefined) {
          const id = yield* singleOrRequire("Interrupt", ctx)
          yield* withBackend(backends, id, (handle) => handle.procedures.Interrupt({ promptId }))
          return
        }
        const owner = yield* locatePrompt(backends, directory, promptId)
        if (Option.isSome(owner)) {
          yield* withBackend(backends, owner.value, (handle) => handle.procedures.Interrupt({ promptId })).pipe(
            Effect.catchTag("UnknownBackend", () => Effect.void)
          )
        }
      }).pipe(mutates([ReactivityKeys.queue, ReactivityKeys.history])),

    FreeMemory: (payload: Rpc.Payload<typeof ComfyRpcs.FreeMemory>) =>
      runSingle("FreeMemory", (handle) => handle.procedures.FreeMemory(payload)).pipe(
        mutates([ReactivityKeys.systemStats])
      ),

    GetHistory: (payload: Rpc.Payload<typeof ComfyRpcs.GetHistory>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          const entries = yield* withBackend(backends, id, (handle) => handle.procedures.GetHistory(payload))
          const recordedAt = yield* DateTime.now
          yield* indexHistoryEntries(id, entries, recordedAt)
          return entries
        }
        if (payload.promptId !== undefined) {
          return yield* locateHistory(backends, directory, payload.promptId)
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetHistory(payload))
        const recordedAt = yield* DateTime.now
        yield* Effect.forEach(all, ({ id, value }) => indexHistoryEntries(id, value, recordedAt), { discard: true })
        return mergeHistory(
          Array.map(all, (item) => item.value),
          payload.maxItems
        )
      }),

    DeleteHistory: ({ promptIds }: { readonly promptIds: ReadonlyArray<PromptId> }) =>
      dispatchByPromptIds(promptIds, (handle, batch) => handle.procedures.DeleteHistory({ promptIds: batch })).pipe(
        mutates([ReactivityKeys.history])
      ),

    ClearHistory: () =>
      runSingle("ClearHistory", (handle) => handle.procedures.ClearHistory(undefined)).pipe(
        mutates([ReactivityKeys.history])
      ),

    GetImage: (ref: Rpc.Payload<typeof ComfyRpcs.GetImage>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          return yield* withBackend(backends, ctx.backendId.value, (handle) => handle.procedures.GetImage(ref))
        }
        if (options.storage === "shared") {
          const id = yield* Effect.scoped(backends.acquireEligible({ requiredTags: ctx.tags }))
          return yield* withBackend(backends, id, (handle) => handle.procedures.GetImage(ref))
        }
        return yield* locateImage(backends, directory, ref)
      }),

    UploadImage: (uploading: Rpc.Payload<typeof ComfyRpcs.UploadImage>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const id = Option.isSome(ctx.backendId)
          ? ctx.backendId.value
          : yield* Effect.scoped(backends.acquireEligible({ requiredTags: ctx.tags }))
        const uploaded = yield* withBackend(backends, id, (handle) => handle.procedures.UploadImage(uploading))
        yield* directory.recordArtifact(uploaded, id)
        return uploaded
      }).pipe(mutates([ReactivityKeys.objectInfo])),

    Run: (payload: Rpc.Payload<typeof ComfyRpcs.Run>) =>
      runStream(payload.promptId, (handle) => handle.procedures.Run(payload)),

    WatchPrompt: (payload: Rpc.Payload<typeof ComfyRpcs.WatchPrompt>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const id = Option.isSome(ctx.backendId)
            ? ctx.backendId.value
            : yield* Effect.flatMap(locatePrompt(backends, directory, payload.promptId), (found) =>
                Effect.fromOption(found).pipe(Effect.mapError(() => new PromptNotFound({ promptId: payload.promptId })))
              )
          const handle = yield* backends.get(id)
          return handle.procedures.WatchPrompt(payload).pipe(Stream.tap((event) => recordRunEvent(id, event)))
        })
      ),

    QueueStatus: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          if (Option.isSome(ctx.backendId)) {
            const handle = yield* backends.get(ctx.backendId.value)
            return handle.procedures.QueueStatus(undefined)
          }
          return mergedQueueStatus
        })
      ),

    Events: (payload: Rpc.Payload<typeof ComfyRpcs.Events>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          if (Option.isSome(ctx.backendId)) {
            const handle = yield* backends.get(ctx.backendId.value)
            return handle.procedures.Events(payload)
          }
          const ids = yield* backends.ids
          if (!Array.isReadonlyArrayNonEmpty(ids)) {
            return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
          }
          if (ids.length === 1) {
            const handle = yield* backends.get(ids[0])
            return handle.procedures.Events(payload)
          }
          const healthRef = yield* Ref.make<StreamHealth>({ live: ids.length, failed: 0, firstError: Option.none() })
          const streams = Array.map(ids, (id) =>
            Stream.unwrap(
              backends.get(id).pipe(
                Effect.map((handle) =>
                  handle.procedures
                    .Events(payload)
                    .pipe(
                      Stream.catchTag("ComfyRequestError", (error) =>
                        Stream.unwrap(
                          Effect.map(recordStreamError(healthRef, error), (terminal) =>
                            Option.isSome(terminal) ? Stream.fail(terminal.value) : Stream.empty
                          )
                        )
                      )
                    )
                ),
                Effect.catchTag("UnknownBackend", () => Effect.succeed(recordStreamDrop(healthRef)))
              )
            )
          )
          return Stream.mergeAll(streams, { concurrency: streams.length })
        })
      ),

    DescribeTemplate: (payload: Rpc.Payload<typeof ComfyRpcs.DescribeTemplate>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const id =
            TemplateSource.guards.Saved(payload.source) && options.storage === "local"
              ? yield* resolveUserdata("DescribeTemplate", ctx)
              : Option.isSome(ctx.backendId)
                ? ctx.backendId.value
                : yield* backends.acquireEligible({ requiredTags: ctx.tags })
          return yield* withBackend(backends, id, (handle) => handle.procedures.DescribeTemplate(payload))
        })
      ),

    RunTemplate: (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const fallback = TemplateSource.guards.Saved(payload.source)
            ? yield* resolveSavedTemplateFallback(ctx)
            : undefined
          return runStream(payload.promptId, (handle) => handle.procedures.RunTemplate(payload), fallback)
        })
      ),

    ListWorkflows: () => runUserdata("ListWorkflows", (handle) => handle.procedures.ListWorkflows(undefined)),

    GetWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.GetWorkflow>) =>
      runUserdata("GetWorkflow", (handle) => handle.procedures.GetWorkflow(payload)),

    SaveWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.SaveWorkflow>) =>
      runUserdata("SaveWorkflow", (handle) => handle.procedures.SaveWorkflow(payload)).pipe(
        mutates([ReactivityKeys.workflows])
      ),

    MoveWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.MoveWorkflow>) =>
      runUserdata("MoveWorkflow", (handle) => handle.procedures.MoveWorkflow(payload)).pipe(
        mutates([ReactivityKeys.workflows])
      ),

    DeleteWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.DeleteWorkflow>) =>
      runUserdata("DeleteWorkflow", (handle) => handle.procedures.DeleteWorkflow(payload)).pipe(
        mutates([ReactivityKeys.workflows])
      ),

    ListTemplates: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListTemplates(undefined),
        (all) => dedupeGallery(Array.flatMap(all, (item) => item.value))
      )
  }
})

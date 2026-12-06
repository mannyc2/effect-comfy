/**
 * Dispatches all 28 `ComfyRpcs` procedures across a `ComfyBackends` pool
 * according to `HostGuards.RoutingContext`, `ComfyRouter`, `PromptDirectory`,
 * `CircuitBreaker`, `ExecutionPlan`, `HostHooks`, and `StorageMode`.
 */
import {
  Array,
  DateTime,
  Effect,
  Exit,
  HashMap,
  HashSet,
  Latch,
  Option,
  Order,
  Predicate,
  Record,
  Ref,
  Scope,
  Stream,
  String,
  TxRef
} from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Reactivity } from "effect/reactivity"
import type { Rpc } from "effect/rpc"
import { type ComfyRequestError, PromptNotFound } from "../../ComfyError.ts"
import type { ServerEvent } from "../../ComfyEvents.ts"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import { ReactivityKeys } from "../../ComfyRpcs.ts"
import {
  filesOf,
  GalleryEntry,
  type HistoryEntry,
  type HistoryV2Entry,
  type JobDetail,
  type JobEntry,
  type JobsPage,
  type NodeSummary,
  type PromptId,
  type Queue,
  RunEvent,
  TemplateSource
} from "../../ComfySchema.ts"
import { makeReactivity } from "../../internal/operations.ts"
import * as Wire from "../../internal/wire.ts"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type { ObjectInfo } from "../../workflow/NodeSpec.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import type { ComfyRouter, RoutingRequest } from "../ComfyRouter.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, type UnknownBackend } from "../HostError.ts"
import { RoutingContext, type RoutingMetadata } from "../HostGuards.ts"
import type { BackendId, StorageMode } from "../HostSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { extractNodeClasses } from "./affinity.ts"
import { guardStreamOpenMapped, isCircuitRejection } from "./circuit.ts"
import { canFailoverRead, canFailoverWrite, runEffectWithFailover, runStreamWithFailover } from "./failover.ts"
import { type HostHooks, runHook } from "./hooks.ts"
import {
  fanOutRead,
  locateHistory,
  locateImage,
  locatePrompt,
  recordOutputs,
  SCATTER_CONCURRENCY,
  scatterByPromptIds,
  withBackend,
  withGuardedBackend
} from "./scatter.ts"

interface DispatchOptions {
  readonly storage: StorageMode
  readonly userdataBackend: BackendId | "shared" | undefined
  readonly router: ComfyRouter["Service"]
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly hooks: Option.Option<HostHooks["Service"]>
}

const isPreQueueFailure = (error: unknown): boolean =>
  isCircuitRejection(error) ||
  Predicate.isTagged(error, "NoAvailableBackend") ||
  Predicate.isTagged(error, "UnknownBackend") ||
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

const byNodeSummaryName: Order.Order<NodeSummary> = Order.mapInput(String.Order, (node) => node.name)

const jobDuration = (job: JobEntry): number =>
  job.executionStartTime !== undefined && job.executionEndTime !== undefined
    ? job.executionEndTime - job.executionStartTime
    : -1

const orderJobs = (
  sortBy: "create_time" | "execution_time" | undefined,
  sortOrder: "asc" | "desc" | undefined
): Order.Order<JobEntry> => {
  const asc: Order.Order<JobEntry> =
    sortBy === "execution_time"
      ? Order.combine(
          Order.mapInput(Order.Number, (job) => jobDuration(job)),
          Order.mapInput(String.Order, (job) => job.id)
        )
      : Order.combine(
          Order.mapInput(Order.Number, (job) => job.createTime),
          Order.mapInput(String.Order, (job) => job.id)
        )
  return sortOrder === "asc" ? asc : Order.flip(asc)
}

const byHistoryV2Oldest: Order.Order<HistoryV2Entry> = Order.combine(
  Order.mapInput(Order.Number, (entry) => entry.createTime ?? entry.priority ?? 0),
  Order.mapInput(String.Order, (entry) => entry.promptId)
)
const byHistoryV2Newest: Order.Order<HistoryV2Entry> = Order.flip(byHistoryV2Oldest)

const dedupeByKey = <A>(items: ReadonlyArray<A>, keyOf: (item: A) => string): ReadonlyArray<A> => {
  let seen = HashSet.empty<string>()
  const out: Array<A> = []
  for (const item of items) {
    const key = keyOf(item)
    if (!HashSet.has(seen, key)) {
      seen = HashSet.add(seen, key)
      out.push(item)
    }
  }
  return out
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
export const mergeHistoryFair = <T>(
  perBackend: ReadonlyArray<ReadonlyArray<T>>,
  promptIdOf: (item: T) => PromptId,
  maxItems?: number
): ReadonlyArray<T> => {
  let seen = HashSet.empty<PromptId>()
  if (maxItems === undefined) {
    const ordered: Array<T> = []
    for (const entries of perBackend) {
      for (const entry of entries) {
        const pid = promptIdOf(entry)
        if (!HashSet.has(seen, pid)) {
          seen = HashSet.add(seen, pid)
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
  const picked: Array<T> = []
  let progressed = true
  while (picked.length < maxItems && progressed) {
    progressed = false
    for (const bucket of buckets) {
      while (bucket.cursor >= 0) {
        const entry = Array.get(bucket.entries, bucket.cursor)
        bucket.cursor -= 1
        if (Option.isSome(entry)) {
          const pid = promptIdOf(entry.value)
          if (!HashSet.has(seen, pid)) {
            seen = HashSet.add(seen, pid)
            picked.push(entry.value)
            progressed = true
            break
          }
        }
      }
      if (picked.length >= maxItems) {
        break
      }
    }
  }
  return Array.reverse(picked)
}

const routingRequestOf = (
  procedure: string,
  kind: "read" | "write",
  ctx: RoutingMetadata,
  workflow?: ApiWorkflow
): RoutingRequest => ({
  procedure,
  kind,
  ...(workflow === undefined ? {} : { workflow, requiredNodeClasses: extractNodeClasses(workflow) }),
  ...(Option.isSome(ctx.affinityKey) ? { affinityKey: ctx.affinityKey.value } : {}),
  ...(Array.isReadonlyArrayNonEmpty(ctx.tags) ? { requiredTags: ctx.tags } : {})
})

interface StreamHealth {
  readonly live: number
  readonly failed: number
  readonly firstError: Option.Option<ComfyRequestError>
}

const recordStreamDrop = (healthRef: Ref.Ref<StreamHealth>): Effect.Effect<Stream.Stream<never, ComfyRequestError>> =>
  Ref.updateAndGet(healthRef, (state) => ({ ...state, live: state.live - 1 })).pipe(
    Effect.map((state) =>
      state.failed > 0 && state.failed >= state.live && Option.isSome(state.firstError)
        ? Stream.fail(state.firstError.value)
        : Stream.empty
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

/** Fans in per-backend `QueueStatus` streams with single-backend error isolation. */
export const mergeQueueStatusStreams = <A>(
  backends: ComfyBackends["Service"],
  ids: Array.NonEmptyReadonlyArray<BackendId>,
  project: (map: HashMap.HashMap<BackendId, Queue>) => A,
  equivalence: (a: A, b: A) => boolean
): Stream.Stream<A, ComfyRequestError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const latest = yield* Ref.make(HashMap.empty<BackendId, Queue>())
      const healthRef = yield* Ref.make<StreamHealth>({ live: ids.length, failed: 0, firstError: Option.none() })
      const streams = Array.map(ids, (id) =>
        Stream.unwrap(
          backends.get(id).pipe(
            Effect.map((handle) =>
              handle.procedures.QueueStatus(undefined).pipe(
                Stream.mapEffect((queue) =>
                  Effect.andThen(
                    backends.reportQueue(id, queue.running.length, queue.pending.length),
                    Ref.updateAndGet(latest, (map) => HashMap.set(map, id, queue)).pipe(
                      Effect.map((map) => project(map))
                    )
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
                      return hadEntry ? Stream.make(project(yield* Ref.get(latest))) : Stream.empty
                    })
                  )
                )
              )
            ),
            Effect.catchTag("UnknownBackend", () => recordStreamDrop(healthRef))
          )
        )
      )
      return Stream.mergeAll(streams, { concurrency: streams.length }).pipe(Stream.changesWith(equivalence))
    })
  )

/** Fans in per-backend `Events` streams with single-backend error isolation. */
export const mergeEventStreams = <A>(
  backends: ComfyBackends["Service"],
  ids: Array.NonEmptyReadonlyArray<BackendId>,
  payload: Rpc.Payload<typeof ComfyRpcs.Events>,
  mapEvent: (id: BackendId, event: ServerEvent) => A
): Stream.Stream<A, ComfyRequestError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const healthRef = yield* Ref.make<StreamHealth>({ live: ids.length, failed: 0, firstError: Option.none() })
      const streams = Array.map(ids, (id) =>
        Stream.unwrap(
          backends.get(id).pipe(
            Effect.map((handle) =>
              handle.procedures.Events(payload).pipe(
                Stream.map((event) => mapEvent(id, event)),
                Stream.catchTag("ComfyRequestError", (error) =>
                  Stream.unwrap(
                    Effect.map(recordStreamError(healthRef, error), (terminal) =>
                      Option.isSome(terminal) ? Stream.fail(terminal.value) : Stream.empty
                    )
                  )
                )
              )
            ),
            Effect.catchTag("UnknownBackend", () => recordStreamDrop(healthRef))
          )
        )
      )
      return Stream.mergeAll(streams, { concurrency: streams.length })
    })
  )

interface WritePlan {
  readonly candidates: Array.NonEmptyReadonlyArray<BackendId>
  readonly existing: boolean
  readonly preserveExistingOwner: boolean
  readonly pinned: boolean
  readonly primaryScope: Scope.Closeable
}

/**
 * Builds the 28 `MultiHostRpcs` handler functions routing every procedure
 * across `backends`, `directory`, `ComfyRouter`, `CircuitBreaker`, and
 * `ExecutionPlan`.
 */
export const makeHandlers = Effect.fnUntraced(function* (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  reactivity: Option.Option<Reactivity.Reactivity>,
  options: DispatchOptions
) {
  const { breaker, hooks, router } = options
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

  const notifyRoute = (
    procedure: string,
    backendId: BackendId,
    candidates: ReadonlyArray<BackendId>,
    pinned: boolean
  ): Effect.Effect<void> =>
    runHook(hooks, (service) => service.onRouteDecision?.({ procedure, backendId, candidates, pinned }))

  const indexQueue = Effect.fnUntraced(function* (id: BackendId, queue: Queue) {
    yield* backends.reportQueue(id, queue.running.length, queue.pending.length)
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
    Effect.andThen(
      Effect.forEach(
        entries,
        (entry) => directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
        { discard: true }
      ),
      recordOutputs(directory, id, entries)
    )

  const indexV2Entries = (id: BackendId, entries: ReadonlyArray<HistoryV2Entry>): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!Array.isReadonlyArrayNonEmpty(entries)) {
        return
      }
      const recordedAt = yield* DateTime.now
      yield* Effect.forEach(
        entries,
        (entry) =>
          Effect.andThen(
            directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
            Effect.forEach(filesOf(entry.outputs), (ref) => directory.recordArtifact(ref, id), { discard: true })
          ),
        { discard: true }
      )
    })

  const indexJobPage = (id: BackendId, page: JobsPage): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!Array.isReadonlyArrayNonEmpty(page.jobs)) {
        return
      }
      const recordedAt = yield* DateTime.now
      yield* Effect.forEach(
        page.jobs,
        (job) => directory.set(job.id, { backendId: id, uncertain: false, recordedAt }),
        { discard: true }
      )
    })

  const recordRunEvent = (
    backendId: BackendId,
    event: RunEvent,
    preserveExistingOwner = false
  ): Effect.Effect<void> => {
    if (RunEvent.guards.Queued(event)) {
      return Effect.andThen(
        preserveExistingOwner ? Effect.void : directory.set(event.promptId, { backendId, uncertain: false }),
        invalidate([ReactivityKeys.queue])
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
      return Effect.andThen(
        preserveExistingOwner ? Effect.void : directory.set(event.promptId, { backendId, uncertain: false }),
        Effect.forEach(filesOf(event.outputs), (ref) => directory.recordArtifact(ref, backendId), { discard: true })
      )
    }
    return Effect.void
  }

  // Picks the sole backend in a 1-backend pool, or requires `x-comfy-backend`
  // when serving multiple backends.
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
    run: (handle: BackendHandle) => Effect.Effect<A, E>,
    notify = false
  ): Effect.Effect<A, E | UnknownBackend | BackendRequired | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      const id = yield* singleOrRequire(procedure, ctx)
      if (notify) {
        yield* notifyRoute(procedure, id, [id], Option.isSome(ctx.backendId))
      }
      return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
    })

  const fanOutMerged = <A>(
    run: (handle: BackendHandle) => Effect.Effect<A, ComfyRequestError>,
    merge: (results: ReadonlyArray<{ readonly id: BackendId; readonly value: A }>) => A
  ): Effect.Effect<A, ComfyRequestError | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        return yield* withGuardedBackend(backends, breaker, ctx.backendId.value, (handle) => run(handle))
      }
      const ids = yield* backends.ids
      if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
        return yield* withGuardedBackend(backends, breaker, ids[0], (handle) => run(handle))
      }
      const all = yield* fanOutRead(backends, (handle) => run(handle), breaker)
      return merge(all)
    })

  const dispatchByPromptIds = (
    promptIds: ReadonlyArray<PromptId>,
    run: (handle: BackendHandle, ids: ReadonlyArray<PromptId>) => Effect.Effect<void, ComfyRequestError>
  ): Effect.Effect<void, ComfyRequestError | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        yield* withGuardedBackend(backends, breaker, ctx.backendId.value, (handle) => run(handle, promptIds))
        return
      }
      yield* scatterByPromptIds(backends, directory, promptIds, (handle, batch) => run(handle, batch), breaker)
    })

  // Resolves a ranked candidate list for idempotent pooled reads (with failover).
  const runPooledRead = <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend> =>
    Effect.gen(function* () {
      if (Option.isSome(ctx.backendId)) {
        const id = ctx.backendId.value
        yield* notifyRoute(procedure, id, [id], true)
        return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
      }
      const candidates = yield* router.route(routingRequestOf(procedure, "read", ctx), yield* backends.snapshots)
      yield* notifyRoute(procedure, candidates[0], candidates, false)
      return yield* runEffectWithFailover(
        candidates,
        breaker,
        (id) => backends.circuitKeyFor(id),
        (error) => canFailoverRead(error),
        hooks,
        (id) => withBackend(backends, id, (handle) => run(handle))
      )
    })

  // Acquires `inFlight` slot for either the pre-reserved primary (`stepIndex === 0`)
  // or a failover candidate (`stepIndex > 0`), optionally reserving `promptId` in `directory`.
  const acquirePlanSlot = Effect.fnUntraced(function* (
    primaryScope: Scope.Closeable,
    backendId: BackendId,
    stepIndex: number,
    promptId?: PromptId
  ): Effect.fn.Return<void, UnknownBackend | NoAvailableBackend, Scope.Scope> {
    if (stepIndex === 0) {
      yield* Effect.addFinalizer(() => Scope.close(primaryScope, Exit.void))
      return
    }
    yield* backends.reserve(backendId)
    if (promptId !== undefined) {
      yield* directory.set(promptId, { backendId, uncertain: true })
    }
  })

  // Runs a pooled non-prompt write (`UploadImage` or shared `*Workflow*`)
  // through `ExecutionPlan` failover with primary/failover `inFlight` tracking.
  const runPooledWrite = <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle, backendId: BackendId) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend> =>
    Effect.scoped(
      Effect.gen(function* () {
        const primaryScope = yield* Scope.make()
        yield* Effect.addFinalizer(() => Scope.close(primaryScope, Exit.void))
        const candidates = yield* Scope.provide(
          backends.reserveWithPlan((plan) =>
            plan((all) => router.route(routingRequestOf(procedure, "write", ctx), all))
          ),
          primaryScope
        )
        yield* notifyRoute(procedure, candidates[0], candidates, false)
        return yield* runEffectWithFailover(
          candidates,
          breaker,
          (id) => backends.circuitKeyFor(id),
          (error) => canFailoverWrite(error),
          hooks,
          (backendId, stepIndex) =>
            Effect.scoped(
              Effect.gen(function* () {
                yield* acquirePlanSlot(primaryScope, backendId, stepIndex)
                const handle = yield* backends.get(backendId)
                return yield* run(handle, backendId)
              })
            ),
          (_backendId, stepIndex) => (stepIndex === 0 ? Scope.close(primaryScope, Exit.void) : Effect.void)
        )
      })
    )

  // Resolves the target backend for userdata (*Workflow*) procedures.
  const resolveUserdataTarget = Effect.fnUntraced(function* (
    procedure: string,
    ctx: RoutingMetadata
  ): Effect.fn.Return<
    { readonly kind: "Shared" } | { readonly kind: "Backend"; readonly backendId: BackendId },
    BackendRequired | NoAvailableBackend
  > {
    if (Option.isSome(ctx.backendId)) {
      return { kind: "Backend", backendId: ctx.backendId.value }
    }
    const ids = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(ids)) {
      return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
    }
    if (ids.length === 1) {
      return { kind: "Backend", backendId: ids[0] }
    }
    if (
      options.userdataBackend === "shared" ||
      (options.userdataBackend === undefined && options.storage === "shared")
    ) {
      return { kind: "Shared" }
    }
    if (options.userdataBackend !== undefined) {
      return { kind: "Backend", backendId: options.userdataBackend }
    }
    return yield* new BackendRequired({ procedure, availableBackends: ids })
  })

  const runUserdataRead = <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | BackendRequired | UnknownBackend | NoAvailableBackend> =>
    Effect.gen(function* () {
      const target = yield* resolveUserdataTarget(procedure, ctx)
      if (target.kind === "Shared") {
        return yield* runPooledRead(procedure, ctx, run)
      }
      const id = target.backendId
      yield* notifyRoute(procedure, id, [id], Option.isSome(ctx.backendId))
      return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
    })

  const runUserdataWrite = <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | BackendRequired | UnknownBackend | NoAvailableBackend> =>
    Effect.gen(function* () {
      const target = yield* resolveUserdataTarget(procedure, ctx)
      if (target.kind === "Shared") {
        return yield* runPooledWrite(procedure, ctx, (handle) => run(handle))
      }
      const id = target.backendId
      yield* notifyRoute(procedure, id, [id], Option.isSome(ctx.backendId))
      return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
    })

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

  const claimTargetedPlan = Effect.fnUntraced(function* (
    targetId: BackendId,
    promptId: PromptId | undefined,
    pinned: boolean,
    primaryScope: Scope.Closeable
  ): Effect.fn.Return<WritePlan, UnknownBackend | NoAvailableBackend> {
    const reservePrimary = (id: BackendId) => Scope.provide(backends.reserve(id), primaryScope)
    if (promptId === undefined) {
      yield* reservePrimary(targetId)
      return { candidates: [targetId], existing: false, preserveExistingOwner: false, pinned, primaryScope }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = yield* directory.getOrReserve(promptId, Effect.succeed(targetId))
      if (!res.existing) {
        yield* reservePrimary(targetId).pipe(Effect.tapError(() => directory.release(promptId, targetId)))
        return { candidates: [targetId], existing: false, preserveExistingOwner: false, pinned, primaryScope }
      }
      if (res.backendId === targetId) {
        return { candidates: [targetId], existing: true, preserveExistingOwner: false, pinned, primaryScope }
      }
      if (!(yield* backends.has(res.backendId))) {
        yield* directory.evict(promptId, res.backendId)
        continue
      }
      if (!pinned) {
        return { candidates: [res.backendId], existing: true, preserveExistingOwner: false, pinned, primaryScope }
      }
      yield* reservePrimary(targetId)
      return { candidates: [targetId], existing: true, preserveExistingOwner: true, pinned, primaryScope }
    }
    yield* reservePrimary(targetId)
    return { candidates: [targetId], existing: true, preserveExistingOwner: true, pinned, primaryScope }
  })

  // Atomically resolves ranked candidates, checks/reserves `promptId` in
  // `PromptDirectory`, and reserves `candidates[0]`'s `inFlight` slot inside
  // `primaryScope` (which Step 0 closes on failover or keeps open for the full
  // execution). Existing `promptId` owners NEVER fail over to a second GPU.
  const claimWritePlan = Effect.fnUntraced(function* (
    procedure: string,
    ctx: RoutingMetadata,
    promptId: PromptId | undefined,
    fallbackBackend?: BackendId,
    workflow?: ApiWorkflow
  ): Effect.fn.Return<WritePlan, UnknownBackend | NoAvailableBackend, Scope.Scope> {
    const primaryScope = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(primaryScope, Exit.void))

    if (Option.isSome(ctx.backendId)) {
      return yield* claimTargetedPlan(ctx.backendId.value, promptId, true, primaryScope)
    }

    if (fallbackBackend !== undefined) {
      return yield* claimTargetedPlan(fallbackBackend, promptId, false, primaryScope)
    }

    const req = routingRequestOf(procedure, "write", ctx, workflow)

    if (promptId === undefined) {
      const candidates = yield* Scope.provide(
        backends.reserveWithPlan((plan) => plan((all) => router.route(req, all))),
        primaryScope
      )
      return { candidates, existing: false, preserveExistingOwner: false, pinned: false, primaryScope }
    }

    const reservePooledPrompt = Scope.provide(
      backends.reserveWithPlan((plan) =>
        Effect.gen(function* () {
          const rankedRef = yield* TxRef.make(Option.none<Array.NonEmptyReadonlyArray<BackendId>>())
          const first = yield* directory.getOrReserve(
            promptId,
            Effect.flatMap(
              plan((all) => router.route(req, all)),
              (ranked) => Effect.as(TxRef.set(rankedRef, Option.some(ranked)), ranked[0])
            )
          )
          const ranked = yield* TxRef.get(rankedRef)
          return { first, ranked }
        })
      ),
      primaryScope
    )

    const { first, ranked } = yield* reservePooledPrompt
    if (first.existing && (yield* backends.has(first.backendId))) {
      // Existing prompt owner: strictly route to that backend only (never failover!).
      return {
        candidates: [first.backendId],
        existing: true,
        preserveExistingOwner: false,
        pinned: false,
        primaryScope
      }
    }
    if (!first.existing) {
      const candidates = Option.getOrElse(ranked, (): Array.NonEmptyReadonlyArray<BackendId> => [first.backendId])
      return { candidates, existing: false, preserveExistingOwner: false, pinned: false, primaryScope }
    }

    // Recorded backend is no longer in the pool; evict and re-select.
    yield* directory.evict(promptId, first.backendId)
    const retry = yield* reservePooledPrompt
    const candidates = Option.getOrElse(retry.ranked, (): Array.NonEmptyReadonlyArray<BackendId> => [
      retry.first.backendId
    ])
    return {
      candidates,
      existing: retry.first.existing,
      preserveExistingOwner: false,
      pinned: false,
      primaryScope
    }
  })

  const runStream = <E>(
    procedure: string,
    promptId: PromptId | undefined,
    start: (handle: BackendHandle) => Stream.Stream<RunEvent, E>,
    fallbackBackend?: BackendId,
    workflow?: ApiWorkflow
  ): Stream.Stream<RunEvent, E | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const openGate = yield* acquireQueueGate(promptId)
        const plan = yield* claimWritePlan(procedure, ctx, promptId, fallbackBackend, workflow)
        yield* notifyRoute(procedure, plan.candidates[0], plan.candidates, plan.pinned)

        const queued = yield* Ref.make(false)

        return runStreamWithFailover(
          plan.candidates,
          breaker,
          (id) => backends.circuitKeyFor(id),
          (error) => canFailoverWrite(error),
          hooks,
          (backendId, stepIndex) =>
            Stream.unwrap(
              Effect.gen(function* () {
                yield* acquirePlanSlot(plan.primaryScope, backendId, stepIndex, promptId)
                const handle = yield* backends.get(backendId)
                return start(handle).pipe(
                  Stream.tap((event) =>
                    Effect.gen(function* () {
                      yield* recordRunEvent(backendId, event, stepIndex === 0 && plan.preserveExistingOwner)
                      if (RunEvent.guards.Queued(event)) {
                        yield* Ref.set(queued, true)
                        yield* openGate
                      }
                    })
                  )
                )
              })
            ),
          (backendId, stepIndex, error) =>
            Effect.gen(function* () {
              if (stepIndex === 0) {
                yield* Scope.close(plan.primaryScope, Exit.void)
              }
              const isExisting = stepIndex === 0 && plan.existing
              if (promptId !== undefined && !isExisting && !(yield* Ref.get(queued)) && isPreQueueFailure(error)) {
                yield* directory.release(promptId, backendId)
              }
            })
        ).pipe(Stream.ensuring(Effect.andThen(openGate, invalidate([ReactivityKeys.queue, ReactivityKeys.history]))))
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
      return mergeQueueStatusStreams(backends, ids, (map) => mergeQueueMap(map), Wire.sameQueue)
    })
  )

  return {
    GetSystemStats: () => runSingle("GetSystemStats", (handle) => handle.procedures.GetSystemStats(undefined), true),

    GetObjectInfo: ({ nodeClass }: { readonly nodeClass?: string | undefined }) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          yield* notifyRoute("GetObjectInfo", id, [id], true)
          const info = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetObjectInfo({ nodeClass })
          )
          if (nodeClass === undefined) {
            yield* backends.reportCapabilities(id, Record.keys(info))
          }
          return info
        }
        const candidates = yield* router.route(
          routingRequestOf("GetObjectInfo", "read", ctx),
          yield* backends.snapshots
        )
        yield* notifyRoute("GetObjectInfo", candidates[0], candidates, false)
        const primary = yield* runEffectWithFailover(
          candidates,
          breaker,
          (id) => backends.circuitKeyFor(id),
          (error) => canFailoverRead(error),
          hooks,
          (id) =>
            withBackend(backends, id, (handle) =>
              Effect.map(handle.procedures.GetObjectInfo({ nodeClass }), (info) => ({ id, info }))
            )
        )
        if (nodeClass === undefined) {
          yield* backends.reportCapabilities(primary.id, Record.keys(primary.info))
        }
        if (nodeClass === undefined || !Record.isEmptyReadonlyRecord(primary.info)) {
          return primary.info
        }
        // On heterogeneous fleets, fall back to the remaining eligible
        // candidates (preserving tags, draining, health, and circuit filtering).
        const others = Array.filter(candidates, (other) => other !== primary.id)
        if (!Array.isReadonlyArrayNonEmpty(others)) {
          return primary.info
        }
        const results = yield* Effect.forEach(
          others,
          (other) =>
            withGuardedBackend(backends, breaker, other, (handle) =>
              handle.procedures.GetObjectInfo({ nodeClass })
            ).pipe(
              Effect.catchTags({
                UnknownBackend: () => Effect.succeed<ObjectInfo>({}),
                NoAvailableBackend: () => Effect.succeed<ObjectInfo>({}),
                ComfyRequestError: () => Effect.succeed<ObjectInfo>({})
              })
            ),
          { concurrency: SCATTER_CONCURRENCY }
        )
        return Option.getOrElse(
          Array.findFirst(results, (info) => !Record.isEmptyReadonlyRecord(info)),
          () => primary.info
        )
      }),

    SearchNodes: (payload: Rpc.Payload<typeof ComfyRpcs.SearchNodes>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          yield* notifyRoute("SearchNodes", id, [id], true)
          return yield* withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.SearchNodes(payload))
        }
        const ids = yield* backends.ids
        if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
          return yield* withGuardedBackend(backends, breaker, ids[0], (handle) =>
            handle.procedures.SearchNodes(payload)
          )
        }
        const limit = payload.limit ?? 50
        const all = yield* fanOutRead(
          backends,
          (handle) => handle.procedures.SearchNodes({ ...payload, limit: 100_000 }),
          breaker
        )
        const merged = Array.sort(
          dedupeByKey(
            Array.flatMap(all, (item) => item.value.nodes),
            (node) => node.name
          ),
          byNodeSummaryName
        )
        return { total: merged.length, nodes: Array.take(merged, limit) }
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
          const plan = yield* claimWritePlan("QueuePrompt", ctx, queueing.promptId, undefined, queueing.workflow)
          yield* notifyRoute("QueuePrompt", plan.candidates[0], plan.candidates, plan.pinned)

          const queued = yield* runEffectWithFailover(
            plan.candidates,
            breaker,
            (id) => backends.circuitKeyFor(id),
            (error) => canFailoverWrite(error),
            hooks,
            (backendId, stepIndex) =>
              Effect.scoped(
                Effect.gen(function* () {
                  yield* acquirePlanSlot(plan.primaryScope, backendId, stepIndex, queueing.promptId)
                  const handle = yield* backends.get(backendId)
                  const result = yield* handle.procedures.QueuePrompt(queueing)
                  if (!(stepIndex === 0 && plan.preserveExistingOwner)) {
                    yield* directory.set(result.promptId, { backendId, uncertain: false })
                  }
                  return result
                })
              ),
            (backendId, stepIndex, error) =>
              Effect.gen(function* () {
                if (stepIndex === 0) {
                  yield* Scope.close(plan.primaryScope, Exit.void)
                }
                const isExisting = stepIndex === 0 && plan.existing
                if (queueing.promptId !== undefined && !isExisting && isPreQueueFailure(error)) {
                  yield* directory.release(queueing.promptId, backendId)
                }
              })
          )
          yield* openGate
          return queued
        })
      ).pipe(mutates([ReactivityKeys.queue])),

    GetQueue: () =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          const queue = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetQueue(undefined)
          )
          yield* indexQueue(id, queue)
          return queue
        }
        const ids = yield* backends.ids
        if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
          const id = ids[0]
          const queue = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetQueue(undefined)
          )
          yield* indexQueue(id, queue)
          return queue
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetQueue(undefined), breaker)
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
          yield* withGuardedBackend(backends, breaker, ctx.backendId.value, (handle) =>
            handle.procedures.Interrupt({ promptId })
          )
          return
        }
        if (promptId === undefined) {
          const id = yield* singleOrRequire("Interrupt", ctx)
          yield* withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.Interrupt({ promptId }))
          return
        }
        const owner = yield* locatePrompt(backends, directory, promptId, breaker)
        if (Option.isSome(owner)) {
          yield* withGuardedBackend(backends, breaker, owner.value, (handle) =>
            handle.procedures.Interrupt({ promptId })
          ).pipe(Effect.catchTag("UnknownBackend", () => Effect.void))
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
          const entries = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetHistory(payload)
          )
          const recordedAt = yield* DateTime.now
          yield* indexHistoryEntries(id, entries, recordedAt)
          return entries
        }
        if (payload.promptId !== undefined) {
          return yield* locateHistory(backends, directory, payload.promptId, breaker)
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetHistory(payload), breaker)
        const recordedAt = yield* DateTime.now
        yield* Effect.forEach(all, ({ id, value }) => indexHistoryEntries(id, value, recordedAt), { discard: true })
        return mergeHistoryFair(
          Array.map(all, (item) => item.value),
          (entry) => entry.promptId,
          payload.maxItems
        )
      }),

    GetHistoryV2: (payload: Rpc.Payload<typeof ComfyRpcs.GetHistoryV2>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          const entries = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetHistoryV2(payload)
          )
          yield* indexV2Entries(id, entries)
          return entries
        }
        if (payload.promptId !== undefined) {
          const owner = yield* locatePrompt(backends, directory, payload.promptId, breaker)
          if (Option.isSome(owner)) {
            const entries = yield* withGuardedBackend(backends, breaker, owner.value, (handle) =>
              handle.procedures.GetHistoryV2(payload)
            )
            yield* indexV2Entries(owner.value, entries)
            return entries
          }
          const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetHistoryV2(payload), breaker)
          const hit = Array.findFirst(all, (item) => Array.isReadonlyArrayNonEmpty(item.value))
          if (Option.isSome(hit)) {
            yield* indexV2Entries(hit.value.id, hit.value.value)
            return hit.value.value
          }
          return []
        }
        const ids = yield* backends.ids
        if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
          const entries = yield* withGuardedBackend(backends, breaker, ids[0], (handle) =>
            handle.procedures.GetHistoryV2(payload)
          )
          yield* indexV2Entries(ids[0], entries)
          return entries
        }
        if (payload.offset !== undefined && payload.offset > 0) {
          const id = yield* singleOrRequire("GetHistoryV2", ctx)
          const entries = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetHistoryV2(payload)
          )
          yield* indexV2Entries(id, entries)
          return entries
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetHistoryV2(payload), breaker)
        yield* Effect.forEach(all, ({ id, value }) => indexV2Entries(id, value), { discard: true })
        const merged = Array.sort(
          dedupeByKey(
            Array.flatMap(all, (item) => item.value),
            (entry) => entry.promptId
          ),
          byHistoryV2Newest
        )
        return payload.maxItems === undefined ? merged : Array.take(merged, payload.maxItems)
      }),

    ListJobs: (payload: Rpc.Payload<typeof ComfyRpcs.ListJobs>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          const page = yield* withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.ListJobs(payload))
          yield* indexJobPage(id, page)
          return page
        }
        const ids = yield* backends.ids
        if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
          const page = yield* withGuardedBackend(backends, breaker, ids[0], (handle) =>
            handle.procedures.ListJobs(payload)
          )
          yield* indexJobPage(ids[0], page)
          return page
        }
        if (payload.after !== undefined || (payload.offset !== undefined && payload.offset > 0)) {
          const id = yield* singleOrRequire("ListJobs", ctx)
          const page = yield* withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.ListJobs(payload))
          yield* indexJobPage(id, page)
          return page
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.ListJobs(payload), breaker)
        yield* Effect.forEach(all, ({ id, value }) => indexJobPage(id, value), { discard: true })
        const limit = payload.limit ?? 100
        const merged = Array.sort(
          dedupeByKey(
            Array.flatMap(all, (item) => item.value.jobs),
            (job) => job.id
          ),
          orderJobs(payload.sortBy, payload.sortOrder)
        )
        const sliced = Array.take(merged, limit)
        const total = Array.reduce(all, 0, (sum, item) => sum + item.value.pagination.total)
        const hasMore = merged.length > limit || Array.some(all, (item) => item.value.pagination.hasMore)
        return {
          jobs: sliced,
          pagination: {
            offset: 0,
            limit,
            total,
            hasMore
          }
        }
      }),

    GetJob: ({ jobId }: Rpc.Payload<typeof ComfyRpcs.GetJob>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const indexJob = (id: BackendId, detail: JobDetail) =>
          Effect.gen(function* () {
            const recordedAt = yield* DateTime.now
            yield* directory.set(detail.id, { backendId: id, uncertain: false, recordedAt })
            if (detail.outputs !== undefined) {
              yield* Effect.forEach(filesOf(detail.outputs), (ref) => directory.recordArtifact(ref, id), {
                discard: true
              })
            }
          })
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          const detail = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.GetJob({ jobId })
          )
          yield* indexJob(id, detail)
          return detail
        }
        const cached = yield* directory.get(jobId)
        if (Option.isSome(cached) && (yield* backends.has(cached.value.backendId))) {
          const cachedId = cached.value.backendId
          const found = yield* withGuardedBackend(backends, breaker, cachedId, (handle) =>
            handle.procedures.GetJob({ jobId })
          ).pipe(
            Effect.asSome,
            Effect.catchTag("PromptNotFound", () => Effect.succeedNone)
          )
          if (Option.isSome(found)) {
            yield* indexJob(cachedId, found.value)
            return found.value
          }
          if (!cached.value.uncertain) {
            return yield* new PromptNotFound({ promptId: jobId })
          }
        }
        const all = yield* fanOutRead(
          backends,
          (handle) =>
            handle.procedures.GetJob({ jobId }).pipe(
              Effect.asSome,
              Effect.catchTag("PromptNotFound", () => Effect.succeedNone)
            ),
          breaker
        )
        const hit = Array.findFirst(all, (item) => Option.map(item.value, (detail) => ({ id: item.id, detail })))
        if (Option.isSome(hit)) {
          yield* indexJob(hit.value.id, hit.value.detail)
          return hit.value.detail
        }
        return yield* new PromptNotFound({ promptId: jobId })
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
          return yield* withGuardedBackend(backends, breaker, ctx.backendId.value, (handle) =>
            handle.procedures.GetImage(ref)
          )
        }
        if (options.storage === "shared") {
          return yield* runPooledRead("GetImage", ctx, (handle) => handle.procedures.GetImage(ref))
        }
        return yield* locateImage(backends, directory, ref, breaker)
      }),

    UploadImage: (uploading: Rpc.Payload<typeof ComfyRpcs.UploadImage>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          yield* notifyRoute("UploadImage", id, [id], true)
          const uploaded = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.UploadImage(uploading)
          )
          yield* directory.recordArtifact(uploaded, id)
          return uploaded
        }
        return yield* runPooledWrite("UploadImage", ctx, (handle, backendId) =>
          Effect.tap(handle.procedures.UploadImage(uploading), (uploaded) =>
            directory.recordArtifact(uploaded, backendId)
          )
        )
      }).pipe(mutates([ReactivityKeys.objectInfo])),

    UploadMask: (uploading: Rpc.Payload<typeof ComfyRpcs.UploadMask>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          yield* notifyRoute("UploadMask", id, [id], true)
          const uploaded = yield* withGuardedBackend(backends, breaker, id, (handle) =>
            handle.procedures.UploadMask(uploading)
          )
          yield* directory.recordArtifact(uploaded, id)
          return uploaded
        }
        if (options.storage === "local") {
          const owner = yield* directory.locateArtifact(uploading.originalRef)
          if (Option.isSome(owner) && (yield* backends.has(owner.value))) {
            const id = owner.value
            yield* notifyRoute("UploadMask", id, [id], false)
            const uploaded = yield* withGuardedBackend(backends, breaker, id, (handle) =>
              handle.procedures.UploadMask(uploading)
            )
            yield* directory.recordArtifact(uploaded, id)
            return uploaded
          }
        }
        return yield* runPooledWrite("UploadMask", ctx, (handle, backendId) =>
          Effect.tap(handle.procedures.UploadMask(uploading), (uploaded) =>
            directory.recordArtifact(uploaded, backendId)
          )
        )
      }).pipe(mutates([ReactivityKeys.objectInfo])),

    Run: (payload: Rpc.Payload<typeof ComfyRpcs.Run>) =>
      runStream("Run", payload.promptId, (handle) => handle.procedures.Run(payload), undefined, payload.workflow),

    WatchPrompt: (payload: Rpc.Payload<typeof ComfyRpcs.WatchPrompt>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const id = Option.isSome(ctx.backendId)
            ? ctx.backendId.value
            : yield* Effect.flatMap(locatePrompt(backends, directory, payload.promptId, breaker), (found) =>
                Effect.fromOption(found).pipe(Effect.mapError(() => new PromptNotFound({ promptId: payload.promptId })))
              )
          const key = yield* backends.circuitKeyFor(id)
          // Acquire the backend handle lazily inside the guarded stream so an
          // open circuit fails fast without building a LayerMap entry.
          return guardStreamOpenMapped(
            breaker,
            key,
            Stream.unwrap(Effect.map(backends.get(id), (handle) => handle.procedures.WatchPrompt(payload)))
          ).pipe(Stream.tap((event) => recordRunEvent(id, event)))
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
          return mergeEventStreams(backends, ids, payload, (_id, event) => event)
        })
      ),

    DescribeTemplate: (payload: Rpc.Payload<typeof ComfyRpcs.DescribeTemplate>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (TemplateSource.guards.Saved(payload.source) && options.storage === "local") {
          return yield* runUserdataRead("DescribeTemplate", ctx, (handle) =>
            handle.procedures.DescribeTemplate(payload)
          )
        }
        return yield* runPooledRead("DescribeTemplate", ctx, (handle) => handle.procedures.DescribeTemplate(payload))
      }),

    RunTemplate: (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const fallback = TemplateSource.guards.Saved(payload.source)
            ? yield* resolveSavedTemplateFallback(ctx)
            : undefined
          return runStream(
            "RunTemplate",
            payload.promptId,
            (handle) => handle.procedures.RunTemplate(payload),
            fallback
          )
        })
      ),

    ListWorkflows: () =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataRead("ListWorkflows", ctx, (handle) => handle.procedures.ListWorkflows(undefined))
      ),

    GetWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.GetWorkflow>) =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataRead("GetWorkflow", ctx, (handle) => handle.procedures.GetWorkflow(payload))
      ),

    SaveWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.SaveWorkflow>) =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataWrite("SaveWorkflow", ctx, (handle) => handle.procedures.SaveWorkflow(payload))
      ).pipe(mutates([ReactivityKeys.workflows])),

    MoveWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.MoveWorkflow>) =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataWrite("MoveWorkflow", ctx, (handle) => handle.procedures.MoveWorkflow(payload))
      ).pipe(mutates([ReactivityKeys.workflows])),

    DeleteWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.DeleteWorkflow>) =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataWrite("DeleteWorkflow", ctx, (handle) => handle.procedures.DeleteWorkflow(payload))
      ).pipe(mutates([ReactivityKeys.workflows])),

    ListTemplates: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListTemplates(undefined),
        (all) => dedupeGallery(Array.flatMap(all, (item) => item.value))
      )
  }
})

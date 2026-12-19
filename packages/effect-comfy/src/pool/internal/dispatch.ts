/**
 * Dispatches all 33 `ComfyRpcs` procedures across a `ComfyBackends` pool
 * according to `PoolRouting.RoutingContext`, `ComfyRouter`, `PromptDirectory`,
 * `CircuitBreaker`, `ExecutionPlan`, `PoolHooks`, and `StorageMode`.
 */
import {
  Array,
  DateTime,
  Effect,
  Exit,
  HashMap,
  Latch,
  Option,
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
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import { ReactivityKeys } from "../../ComfyRpcs.ts"
import { type PromptId, type Queue, RunEvent, TemplateSource } from "../../ComfySchema.ts"
import { makeReactivity } from "../../internal/operations.ts"
import * as Wire from "../../internal/wire.ts"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type { ObjectInfo } from "../../workflow/NodeSpec.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import type { ComfyRouter } from "../ComfyRouter.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, type UnknownBackend } from "../PoolError.ts"
import { type PoolHooks, runHook } from "../PoolHooks.ts"
import { RoutingContext, type RoutingMetadata } from "../PoolRouting.ts"
import type { BackendId, StorageMode } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { extractTemplateAffinity } from "./affinity.ts"
import { guardStreamOpenMapped } from "./circuit.ts"
import { makeIndexer } from "./dispatchIndex.ts"
import {
  byHistoryV2Newest,
  byNodeSummaryName,
  dedupeByKey,
  dedupeGallery,
  isPreQueueFailure,
  mergeHistoryFair,
  mergeQueueMap,
  mergeQueues,
  orderJobs,
  routingRequestOf
} from "./dispatchMerge.ts"
import { mergeEventStreams, mergeQueueStatusStreams } from "./dispatchStreams.ts"
import { canFailoverRead, canFailoverWrite, runEffectWithFailover, runStreamWithFailover } from "./failover.ts"
import {
  fanOutRead,
  locateHistory,
  findImage,
  locateImage,
  locatePrompt,
  SCATTER_CONCURRENCY,
  scatterByPromptIds,
  withBackend,
  withGuardedBackend
} from "./scatter.ts"
import { fileRefsIn } from "./uploads.ts"

export { mergeEventStreams, mergeHistoryFair, mergeQueueStatusStreams }

/** Collaborators and storage policy controlling pooled RPC dispatch. */
export interface DispatchOptions {
  readonly storage: StorageMode
  readonly userdataBackend: BackendId | "shared" | undefined
  readonly router: ComfyRouter["Service"]
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly hooks: Option.Option<PoolHooks["Service"]>
  /** The prompts whose first `POST /prompt` is in flight, shared by every consumer of the pool. */
  readonly pendingQueue: Ref.Ref<HashMap.HashMap<PromptId, Latch.Latch>>
}

interface WritePlan {
  readonly candidates: Array.NonEmptyReadonlyArray<BackendId>
  readonly existing: boolean
  readonly preserveExistingOwner: boolean
  readonly pinned: boolean
  readonly primaryScope: Scope.Closeable
}

/** What a write's payload says about where it should go, when no header pins it. */
interface WriteHints {
  /** The backend holding a saved template the write runs. */
  readonly savedOn?: BackendId | undefined
  /** The workflow it runs, for capability and affinity routing. */
  readonly workflow?: ApiWorkflow | undefined
  /** Values that may name files uploaded earlier: under `storage: "local"` the write goes where they are. */
  readonly inputs?: ReadonlyArray<unknown> | undefined
  /** Works out an affinity key, asked only when the request has none and the router ranks by one. */
  readonly affinity?: Effect.Effect<Option.Option<string>> | undefined
}

/** Singleflight gate per `promptId` while its initial `POST /prompt` is in flight. */
const makeQueueGate = (
  directory: PromptDirectory["Service"],
  pendingQueue: Ref.Ref<HashMap.HashMap<PromptId, Latch.Latch>>
) => {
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

  return (promptId: PromptId | undefined): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> => {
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
}

/**
 * Builds the 33 `PooledRpcs` handler functions routing every `ComfyRpcs`
 * procedure across `backends`, `directory`, `ComfyRouter`, `CircuitBreaker`,
 * and `ExecutionPlan`.
 */
export const makeHandlers = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  reactivity: Option.Option<Reactivity.Reactivity>,
  options: DispatchOptions
) => {
  const { breaker, hooks, router } = options
  const { invalidate, mutates } = makeReactivity(reactivity)
  const acquireQueueGate = makeQueueGate(directory, options.pendingQueue)
  const { indexHistoryEntries, indexJob, indexJobPage, indexQueue, indexV2Entries, recordRunEvent } = makeIndexer(
    backends,
    directory,
    invalidate
  )

  const notifyRoute = (
    procedure: string,
    backendId: BackendId,
    candidates: ReadonlyArray<BackendId>,
    pinned: boolean
  ): Effect.Effect<void> =>
    runHook(hooks, (service) => service.onRouteDecision?.({ procedure, backendId, candidates, pinned }))

  // Resolves an explicit `x-comfy-backend` or the sole backend in a 1-backend pool.
  const pinnedOrSole = Effect.fnUntraced(function* (ctx: RoutingMetadata): Effect.fn.Return<Option.Option<BackendId>> {
    if (Option.isSome(ctx.backendId)) {
      return ctx.backendId
    }
    const ids = yield* backends.ids
    return Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1 ? Option.some(ids[0]) : Option.none()
  })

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
      const direct = yield* pinnedOrSole(yield* RoutingContext)
      if (Option.isSome(direct)) {
        return yield* withGuardedBackend(backends, breaker, direct.value, (handle) => run(handle))
      }
      return merge(yield* fanOutRead(backends, (handle) => run(handle), breaker))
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

  const runPooledRead = Effect.fnUntraced(function* <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.fn.Return<A, E | UnknownBackend | NoAvailableBackend> {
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

  const runUserdataRead = Effect.fnUntraced(function* <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.fn.Return<A, E | BackendRequired | UnknownBackend | NoAvailableBackend> {
    const target = yield* resolveUserdataTarget(procedure, ctx)
    if (target.kind === "Shared") {
      return yield* runPooledRead(procedure, ctx, run)
    }
    const id = target.backendId
    yield* notifyRoute(procedure, id, [id], Option.isSome(ctx.backendId))
    return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
  })

  const runUserdataWrite = Effect.fnUntraced(function* <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.fn.Return<A, E | BackendRequired | UnknownBackend | NoAvailableBackend> {
    const target = yield* resolveUserdataTarget(procedure, ctx)
    if (target.kind === "Shared") {
      return yield* runPooledWrite(procedure, ctx, (handle) => run(handle))
    }
    const id = target.backendId
    yield* notifyRoute(procedure, id, [id], Option.isSome(ctx.backendId))
    return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
  })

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

  // Under `storage: "local"`, the one backend still in the pool that holds
  // every upload `values` name. Uploads spread over several backends leave
  // the choice to the router: no backend can run the write as sent.
  const uploadsOwner = Effect.fnUntraced(function* (
    values: ReadonlyArray<unknown>
  ): Effect.fn.Return<Option.Option<BackendId>> {
    if (options.storage !== "local") {
      return Option.none()
    }
    const located = yield* Effect.forEach(fileRefsIn(values), (ref) => directory.locateArtifact(ref))
    const owners = yield* Effect.filter(Array.dedupe(Array.getSomes(located)), (id) => backends.has(id))
    return owners.length === 1 ? Array.head(owners) : Option.none()
  })

  // The affinity key of the workflow a `RunTemplate` will run, from its
  // template described on one backend; none in a pool of one, where there is
  // nothing to choose. Best effort: when the description fails, the backend
  // that runs the template reports the problem.
  const describedAffinity = (
    payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>,
    ctx: RoutingMetadata
  ): Effect.Effect<Option.Option<string>> =>
    Effect.gen(function* () {
      const ids = yield* backends.ids
      if (ids.length < 2) {
        return Option.none<string>()
      }
      const description = yield* runPooledRead("DescribeTemplate", ctx, (handle) =>
        handle.procedures.DescribeTemplate({
          source: payload.source,
          settings: payload.settings,
          uploading: Record.keys(payload.uploads ?? {})
        })
      )
      return extractTemplateAffinity(description, payload.params ?? {})
    }).pipe(
      Effect.catch(({ _tag: reason }) =>
        Effect.as(
          Effect.logDebug("RunTemplate routes without an affinity key: describing its template failed").pipe(
            Effect.annotateLogs({ reason })
          ),
          Option.none()
        )
      )
    )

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
  // `PromptDirectory`, and reserves `candidates[0]`'s `inFlight` slot. Existing
  // `promptId` owners NEVER fail over to a second GPU.
  // A header's backend comes first, then where the write's data is (a saved
  // template, then its uploads), and only then the router.
  const claimWritePlan = Effect.fnUntraced(function* (
    procedure: string,
    ctx: RoutingMetadata,
    promptId: PromptId | undefined,
    hints: WriteHints
  ): Effect.fn.Return<WritePlan, UnknownBackend | NoAvailableBackend, Scope.Scope> {
    const primaryScope = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(primaryScope, Exit.void))

    if (Option.isSome(ctx.backendId)) {
      return yield* claimTargetedPlan(ctx.backendId.value, promptId, true, primaryScope)
    }
    const savedOn = Option.fromUndefinedOr(hints.savedOn)
    const target = Option.isSome(savedOn) ? savedOn : yield* uploadsOwner(hints.inputs ?? [])
    if (Option.isSome(target)) {
      return yield* claimTargetedPlan(target.value, promptId, false, primaryScope)
    }

    const derived =
      Option.isNone(ctx.affinityKey) && router.usesAffinity === true && hints.affinity !== undefined
        ? yield* hints.affinity
        : Option.none<string>()
    const req = routingRequestOf(procedure, "write", ctx, hints.workflow, Option.getOrUndefined(derived))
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
    hints: WriteHints
  ): Stream.Stream<RunEvent, E | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const openGate = yield* acquireQueueGate(promptId)
        const plan = yield* claimWritePlan(procedure, ctx, promptId, hints)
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
                  Stream.tap(
                    Effect.fnUntraced(function* (event) {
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
          Effect.fnUntraced(function* (backendId, stepIndex, error) {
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

  const fetchAndRecordUpload = Effect.fnUntraced(function* <U extends Rpc.Success<typeof ComfyRpcs.UploadImage>>(
    procedure: string,
    id: BackendId,
    pinned: boolean,
    upload: (handle: BackendHandle) => Effect.Effect<U, ComfyRequestError>
  ) {
    yield* notifyRoute(procedure, id, [id], pinned)
    const uploaded = yield* withGuardedBackend(backends, breaker, id, (handle) => upload(handle))
    yield* directory.recordArtifact(uploaded, id)
    return uploaded
  })

  const runOnSingleAndIndex = Effect.fnUntraced(function* <A, E>(
    id: BackendId,
    run: (handle: BackendHandle) => Effect.Effect<A, E>,
    index: (id: BackendId, value: A) => Effect.Effect<void>
  ) {
    const value = yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
    yield* index(id, value)
    return value
  })

  return {
    // --- System & discovery ---

    GetSystemStats: () => runSingle("GetSystemStats", (handle) => handle.procedures.GetSystemStats(undefined), true),

    GetObjectInfo: Effect.fnUntraced(function* ({ nodeClass }: { readonly nodeClass?: string | undefined }) {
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
      const candidates = yield* router.route(routingRequestOf("GetObjectInfo", "read", ctx), yield* backends.snapshots)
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
      // On heterogeneous fleets, fall back to the remaining eligible candidates.
      const others = Array.filter(candidates, (other) => other !== primary.id)
      if (!Array.isReadonlyArrayNonEmpty(others)) {
        return primary.info
      }
      const results = yield* Effect.forEach(
        others,
        (other) =>
          withGuardedBackend(backends, breaker, other, (handle) => handle.procedures.GetObjectInfo({ nodeClass })).pipe(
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

    SearchNodes: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.SearchNodes>) {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        const id = ctx.backendId.value
        yield* notifyRoute("SearchNodes", id, [id], true)
        return yield* withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.SearchNodes(payload))
      }
      const direct = yield* pinnedOrSole(ctx)
      if (Option.isSome(direct)) {
        return yield* withGuardedBackend(backends, breaker, direct.value, (handle) =>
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

    ListTemplates: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListTemplates(undefined),
        (all) => dedupeGallery(Array.flatMap(all, (item) => item.value))
      ),

    // --- Queue & execution ---

    QueuePrompt: (queueing: Rpc.Payload<typeof ComfyRpcs.QueuePrompt>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const openGate = yield* acquireQueueGate(queueing.promptId)
          const plan = yield* claimWritePlan("QueuePrompt", ctx, queueing.promptId, {
            workflow: queueing.workflow,
            inputs: [queueing.workflow]
          })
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
            Effect.fnUntraced(function* (backendId, stepIndex, error) {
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

    GetQueue: Effect.fnUntraced(function* () {
      const direct = yield* pinnedOrSole(yield* RoutingContext)
      if (Option.isSome(direct)) {
        return yield* runOnSingleAndIndex(
          direct.value,
          (handle) => handle.procedures.GetQueue(undefined),
          (id, queue) => indexQueue(id, queue)
        )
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

    Run: (payload: Rpc.Payload<typeof ComfyRpcs.Run>) =>
      runStream("Run", payload.promptId, (handle) => handle.procedures.Run(payload), {
        workflow: payload.workflow,
        inputs: [payload.workflow]
      }),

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
          // Acquire lazily inside the guarded stream so an open circuit fails fast without building a LayerMap entry.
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
          const direct = yield* pinnedOrSole(yield* RoutingContext)
          if (Option.isSome(direct)) {
            const handle = yield* backends.get(direct.value)
            return handle.procedures.Events(payload)
          }
          const ids = yield* backends.ids
          if (!Array.isReadonlyArrayNonEmpty(ids)) {
            return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
          }
          return mergeEventStreams(backends, ids, payload, (_id, event) => event)
        })
      ),

    // --- History & jobs ---

    GetHistory: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.GetHistory>) {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        return yield* runOnSingleAndIndex(
          ctx.backendId.value,
          (handle) => handle.procedures.GetHistory(payload),
          (id, entries) => Effect.flatMap(DateTime.now, (recordedAt) => indexHistoryEntries(id, entries, recordedAt))
        )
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

    GetHistoryV2: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.GetHistoryV2>) {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        return yield* runOnSingleAndIndex(
          ctx.backendId.value,
          (handle) => handle.procedures.GetHistoryV2(payload),
          (id, entries) => indexV2Entries(id, entries)
        )
      }
      if (payload.promptId !== undefined) {
        const owner = yield* locatePrompt(backends, directory, payload.promptId, breaker)
        if (Option.isSome(owner)) {
          return yield* runOnSingleAndIndex(
            owner.value,
            (handle) => handle.procedures.GetHistoryV2(payload),
            (id, entries) => indexV2Entries(id, entries)
          )
        }
        const all = yield* fanOutRead(backends, (handle) => handle.procedures.GetHistoryV2(payload), breaker)
        const hit = Array.findFirst(all, (item) => Array.isReadonlyArrayNonEmpty(item.value))
        if (Option.isSome(hit)) {
          yield* indexV2Entries(hit.value.id, hit.value.value)
          return hit.value.value
        }
        return []
      }
      const direct = yield* pinnedOrSole(ctx)
      if (Option.isSome(direct)) {
        return yield* runOnSingleAndIndex(
          direct.value,
          (handle) => handle.procedures.GetHistoryV2(payload),
          (id, entries) => indexV2Entries(id, entries)
        )
      }
      if (payload.offset !== undefined && payload.offset > 0) {
        const id = yield* singleOrRequire("GetHistoryV2", ctx)
        return yield* runOnSingleAndIndex(
          id,
          (handle) => handle.procedures.GetHistoryV2(payload),
          (target, entries) => indexV2Entries(target, entries)
        )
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

    ListJobs: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.ListJobs>) {
      const ctx = yield* RoutingContext
      const direct = yield* pinnedOrSole(ctx)
      if (Option.isSome(direct)) {
        return yield* runOnSingleAndIndex(
          direct.value,
          (handle) => handle.procedures.ListJobs(payload),
          (id, page) => indexJobPage(id, page)
        )
      }
      if (payload.after !== undefined || (payload.offset !== undefined && payload.offset > 0)) {
        const id = yield* singleOrRequire("ListJobs", ctx)
        return yield* runOnSingleAndIndex(
          id,
          (handle) => handle.procedures.ListJobs(payload),
          (target, page) => indexJobPage(target, page)
        )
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
        pagination: { offset: 0, limit, total, hasMore }
      }
    }),

    GetJob: Effect.fnUntraced(function* ({ jobId }: Rpc.Payload<typeof ComfyRpcs.GetJob>) {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        return yield* runOnSingleAndIndex(
          ctx.backendId.value,
          (handle) => handle.procedures.GetJob({ jobId }),
          (id, detail) => indexJob(id, detail)
        )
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

    // --- Media & uploads ---

    GetImage: Effect.fnUntraced(function* (ref: Rpc.Payload<typeof ComfyRpcs.GetImage>) {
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
          return yield* fetchAndRecordUpload("UploadImage", ctx.backendId.value, true, (handle) =>
            handle.procedures.UploadImage(uploading)
          )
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
          return yield* fetchAndRecordUpload("UploadMask", ctx.backendId.value, true, (handle) =>
            handle.procedures.UploadMask(uploading)
          )
        }
        // ComfyUI answers a mask upload whose original it lacks with 200 and
        // a reference, writing nothing, so under local storage the mask goes
        // where the original is, found by downloading it when the directory
        // has no record (a pool restarted, an image that came another way).
        if (options.storage === "local") {
          const known = yield* directory.locateArtifact(uploading.originalRef)
          const owner =
            Option.isSome(known) && (yield* backends.has(known.value))
              ? known.value
              : (yield* findImage(backends, directory, uploading.originalRef, breaker)).backendId
          return yield* fetchAndRecordUpload("UploadMask", owner, false, (handle) =>
            handle.procedures.UploadMask(uploading)
          )
        }
        return yield* runPooledWrite("UploadMask", ctx, (handle, backendId) =>
          Effect.tap(handle.procedures.UploadMask(uploading), (uploaded) =>
            directory.recordArtifact(uploaded, backendId)
          )
        )
      }).pipe(mutates([ReactivityKeys.objectInfo])),

    // --- Templates & saved workflows (userdata) ---

    DescribeTemplate: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.DescribeTemplate>) {
      const ctx = yield* RoutingContext
      if (TemplateSource.guards.Saved(payload.source) && options.storage === "local") {
        return yield* runUserdataRead("DescribeTemplate", ctx, (handle) => handle.procedures.DescribeTemplate(payload))
      }
      return yield* runPooledRead("DescribeTemplate", ctx, (handle) => handle.procedures.DescribeTemplate(payload))
    }),

    RunTemplate: (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const savedOn = TemplateSource.guards.Saved(payload.source)
            ? yield* resolveSavedTemplateFallback(ctx)
            : undefined
          return runStream("RunTemplate", payload.promptId, (handle) => handle.procedures.RunTemplate(payload), {
            savedOn,
            // An inline workflow and the params may name files uploaded earlier;
            // `uploads` are sent with the run to whichever backend it goes to.
            inputs: [
              payload.params,
              TemplateSource.guards.Inline(payload.source) ? payload.source.workflow : undefined
            ],
            affinity: describedAffinity(payload, ctx)
          })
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
      ).pipe(mutates([ReactivityKeys.workflows]))
  }
}

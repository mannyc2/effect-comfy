/**
 * Dispatches every `ComfyRpcs` procedure across a `ComfyBackends` pool
 * according to `PoolRouting.RoutingContext`, `ComfyRouter`, `PromptDirectory`,
 * `CircuitBreaker`, `ExecutionPlan`, `PoolHooks`, and `StorageMode`.
 */
import { Array, Effect, Exit, Option, Predicate, Record, Ref, Result, Scope, Stream, TxRef } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Rpc } from "effect/rpc"
import { type ComfyRequestError, PromptNotFound } from "../../ComfyError.ts"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import {
  type Asset,
  assetFile,
  type AssetId,
  type ImageRef,
  type PromptId,
  RunEvent,
  type TagCount,
  TemplateSource
} from "../../ComfySchema.ts"
import { withCallDetails } from "../../internal/callDetails.ts"
import { StoreUpload, type Uploading } from "../../internal/files.ts"
import { isNotFound } from "../../internal/http.ts"
import { searchTemplates } from "../../internal/templateSearch.ts"
import * as Wire from "../../internal/wire.ts"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import type { ComfyRouter } from "../ComfyRouter.ts"
import {
  BackendRequired,
  type NoAvailableBackend,
  type PoolError,
  type UnknownBackend,
  type UploadNotCopied
} from "../PoolError.ts"
import type { PoolHooks } from "../PoolHooks.ts"
import { RoutingContext, type RoutingMetadata } from "../PoolRouting.ts"
import { PoolAffinity } from "../PoolAffinity.ts"
import type { BackendId, BackendSnapshot, StorageMode } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { extractTemplateAffinity } from "./affinity.ts"
import type { PooledCall } from "./calls.ts"
import { guardStreamOpenMapped } from "./circuit.ts"
import { makeIndexer } from "./dispatchIndex.ts"
import {
  dedupeGallery,
  isPreQueueFailure,
  mergeAssets,
  mergeAssetTags,
  mergeHistoryFair,
  mergeJobs,
  mergeNames,
  mergeNodeReplacements,
  mergeNodeSummaries,
  mergeQueueMap,
  mergeQueues,
  mergeRefinedAssetTags,
  routingRequestOf
} from "./dispatchMerge.ts"
import { mergeEventStreams, mergeQueueStatusStreams } from "./dispatchStreams.ts"
import { canFailoverRead, canFailoverWrite, runEffectWithFailover, runStreamWithFailover } from "./failover.ts"
import {
  answerFrom,
  emptyPool,
  fanOutRead,
  findAsset,
  findHashHolders,
  findImage,
  findMaker,
  findModelMetadata,
  findSuggestions,
  hasAssetHash,
  leaseForCall,
  locateImage,
  locateImageStream,
  nameBackends,
  search,
  streamFromBackend,
  withBackend,
  withCallBackend,
  withGuardedBackend
} from "./scatter.ts"
import { hasAllTags, isReadyBackend } from "./eligibility.ts"
import { makeCopier } from "./replicate.ts"
import { makePromptLookup } from "./promptLookup.ts"
import { reportOnlyRoute } from "./routeReport.ts"
import { keepsNames, makeUploader, requestedFile, type SendUpload } from "./uploadNames.ts"
import { canonicalRef, type FileSources, filesNamedBy } from "./uploads.ts"
import { internalsOf } from "./backendInternals.ts"

export { mergeEventStreams, mergeHistoryFair, mergeQueueStatusStreams }

/** Collaborators and storage policy controlling pooled RPC dispatch. */
export interface DispatchOptions {
  readonly storage: StorageMode
  readonly userdataBackend: BackendId | "shared" | undefined
  readonly router: ComfyRouter["Service"]
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly hooks: Option.Option<PoolHooks["Service"]>
}

/** Where a write goes: its candidates, first to last. */
interface Placement {
  readonly candidates: Array.NonEmptyReadonlyArray<BackendId>
  readonly existing: boolean
  readonly preserveExistingOwner: boolean
  readonly pinned: boolean
}

/**
 * The slot a pooled write holds of the backend that runs it. The first is
 * taken as the write is placed, and `first` closes when that backend is done
 * with it; one that the write fails over to gives its slot as it is tried.
 */
interface WriteSlot {
  readonly call: PooledCall
  readonly first: Scope.Closeable
}

/** Gives back the slot a write was placed with, once the first backend it was tried on failed. */
const closeFirst = ({ first }: WriteSlot, stepIndex: number): Effect.Effect<void> =>
  stepIndex === 0 ? Scope.close(first, Exit.void) : Effect.void

interface WritePlan extends Placement {
  readonly slot: WriteSlot
  /** Uploads to copy to whichever candidate runs the write, before it is queued there. */
  readonly copies: ReadonlyArray<ImageRef>
}

/**
 * What the files a write names need of the backend that runs it, under
 * `storage: "local"`; nothing under shared storage.
 */
interface FileNeeds {
  /**
   * The uploads in the input folder that a backend in the pool holds: copied
   * to whichever backend runs the write.
   */
  readonly copies: ReadonlyArray<ImageRef>
  /**
   * The backends in the pool that hold every output or temp file the write
   * names and the pool knows of. Those are not copied: written into another
   * backend's output folder, a file would replace that backend's own output
   * of the same name. None when the write names no such file, or no backend
   * holds them all.
   */
  readonly holders: Option.Option<Array.NonEmptyReadonlyArray<BackendId>>
  /**
   * An output or temp file the write names that several backends made one of:
   * the name does not say whose, so only a pinned backend may load it.
   */
  readonly unclear: Option.Option<{ readonly ref: ImageRef; readonly holders: ReadonlyArray<BackendId> }>
}

/** What a write's payload says about where it should go, when no header pins it. */
interface WriteHints {
  /** The backend holding a saved template the write runs. */
  readonly savedOn?: BackendId | undefined
  /** The workflow it runs, for capability and affinity routing. */
  readonly workflow?: ApiWorkflow | undefined
  /**
   * What may name files uploaded earlier: under `storage: "local"` they are
   * copied to the backend that runs the write.
   */
  readonly files?: FileSources | undefined
  /** Works out an affinity key, asked only when the request has none and the router ranks by one. */
  readonly affinity?: Effect.Effect<Option.Option<string>> | undefined
}

// The backends a write may go to, when only some can take it.
const snapshotsAmong = (
  all: ReadonlyArray<BackendSnapshot>,
  among: Option.Option<ReadonlyArray<BackendId>>
): ReadonlyArray<BackendSnapshot> =>
  Option.match(among, {
    onNone: () => all,
    onSome: (ids) => Array.filter(all, (snapshot) => Array.contains(ids, snapshot.id))
  })

/** The most tags `GET /api/tags` answers with at once. */
const maxTagsPage = 1000

// Every tag of one backend that a pool-wide page could be made of.
const allTags = (
  handle: BackendHandle,
  { includeUnused, prefix }: Pick<Rpc.Payload<typeof ComfyRpcs.ListAssetTags>, "includeUnused" | "prefix">
) =>
  Stream.runCollect(
    Stream.paginate(0, (offset) =>
      Effect.map(
        handle.procedures.ListAssetTags({ prefix, includeUnused, sortBy: "name_asc", limit: maxTagsPage, offset }),
        (page): readonly [ReadonlyArray<TagCount>, Option.Option<number>] => [
          page.tags,
          page.hasMore ? Option.some(offset + maxTagsPage) : Option.none()
        ]
      )
    )
  )

/**
 * Builds the `PooledRpcs` handler functions routing every `ComfyRpcs`
 * procedure across `backends`, `directory`, `ComfyRouter`, `CircuitBreaker`,
 * and `ExecutionPlan`. A write invalidates `ReactivityKeys` where it is done,
 * in the backend's own procedures, so nothing here does.
 */
export const makeHandlers = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  options: DispatchOptions
) => {
  const { breaker, hooks, router } = options
  const copyUploads = makeCopier(backends, directory, breaker)
  const uploader = makeUploader(backends, directory, breaker)
  // A call queueing a prompt id waits while another call through the pool
  // queues it, until the directory records an owner it is sure of.
  const acquireQueueGate = (promptId: PromptId | undefined): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> =>
    promptId === undefined
      ? Effect.succeed(Effect.void)
      : internalsOf(backends).queueGate(
          promptId,
          Effect.map(directory.get(promptId), (owner) => Option.exists(owner, (entry) => !entry.uncertain))
        )
  const { readHistory, readJob, readJobs, readQueue, recordRunEvent } = makeIndexer(backends, directory)
  const prompts = makePromptLookup(backends, directory, breaker)

  // For a call that goes to one backend or none: one that may fail over is
  // reported by `runEffectWithFailover` and `runStreamWithFailover`.
  const notifyRoute = (procedure: string, backendId: BackendId, pinned: boolean): Effect.Effect<void> =>
    reportOnlyRoute(hooks, { procedure, backendId, pinned })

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
      return yield* emptyPool()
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
        yield* notifyRoute(procedure, id, Option.isSome(ctx.backendId))
      }
      return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
    })

  // Asks the backend that the call names, or the only one there is. When there
  // are more, `several` is the answer.
  const askOneOr = <A, E, E2>(
    ask: (handle: BackendHandle) => Effect.Effect<A, E>,
    several: Effect.Effect<A, E2>
  ): Effect.Effect<A, E | E2 | UnknownBackend | NoAvailableBackend, RoutingContext> =>
    Effect.gen(function* () {
      const one = yield* pinnedOrSole(yield* RoutingContext)
      return yield* Option.isSome(one)
        ? withGuardedBackend(backends, breaker, one.value, (handle) => ask(handle))
        : several
    })

  // The answers of all backends, as one.
  const askEach = <A, B, E>(
    ask: (handle: BackendHandle) => Effect.Effect<A, E>,
    merge: (answers: ReadonlyArray<A>) => B
  ): Effect.Effect<B, E | NoAvailableBackend> =>
    Effect.map(
      fanOutRead(backends, (handle) => ask(handle), breaker),
      (answers) => merge(Array.map(answers, ({ value }) => value))
    )

  const fanOutMerged = <A, E>(
    ask: (handle: BackendHandle) => Effect.Effect<A, E>,
    merge: (answers: ReadonlyArray<A>) => A
  ) =>
    askOneOr(
      (handle) => ask(handle),
      askEach(
        (handle) => ask(handle),
        (all) => merge(all)
      )
    )

  const listTemplates = fanOutMerged(
    (handle) => handle.procedures.ListTemplates(undefined),
    (all) => dedupeGallery(Array.flatten(all))
  )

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
      // Each backend's write invalidates the same keys: once, when all are done.
      yield* backends.reactivity.withBatch(prompts.sendToOwners(promptIds, (handle, batch) => run(handle, batch)))
    })

  const runPooledRead = Effect.fnUntraced(function* <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.fn.Return<A, E | UnknownBackend | NoAvailableBackend> {
    if (Option.isSome(ctx.backendId)) {
      const id = ctx.backendId.value
      yield* notifyRoute(procedure, id, true)
      return yield* withGuardedBackend(backends, breaker, id, (handle) => run(handle))
    }
    const candidates = yield* router.route(routingRequestOf(procedure, "read", ctx), yield* backends.snapshots)
    return yield* runEffectWithFailover({
      call: { procedure },
      candidates,
      breaker,
      circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
      shouldFailover: (error) => canFailoverRead(error),
      hooks,
      run: (id) => withCallBackend(backends, id, (handle) => run(handle))
    })
  })

  const openSlot = Effect.gen(function* () {
    const first = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(first, Exit.void))
    return { call: yield* internalsOf(backends).startCall, first }
  })

  const takeSlot = Effect.fnUntraced(function* (
    { call, first }: WriteSlot,
    backendId: BackendId,
    stepIndex: number,
    promptId?: PromptId
  ): Effect.fn.Return<void, UnknownBackend | NoAvailableBackend, Scope.Scope> {
    if (stepIndex === 0) {
      yield* Effect.addFinalizer(() => Scope.close(first, Exit.void))
      return
    }
    yield* call.reserve(backendId)
    if (promptId !== undefined) {
      yield* directory.set(promptId, { backendId, uncertain: true })
    }
  })

  // `among` limits which backends the router is offered, and `first` names
  // some to try before the others it ranks; `shouldFailover` says which
  // failures did nothing, so another backend may try.
  const runPooledWrite = <A, E>(
    procedure: string,
    ctx: RoutingMetadata,
    run: (handle: BackendHandle, backendId: BackendId) => Effect.Effect<A, E>,
    {
      among = Option.none(),
      first = [],
      shouldFailover = (error) => canFailoverWrite(error)
    }: {
      readonly among?: Option.Option<ReadonlyArray<BackendId>>
      readonly first?: ReadonlyArray<BackendId>
      readonly shouldFailover?: (error: unknown) => boolean
    } = {}
  ): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend> =>
    Effect.scoped(
      Effect.gen(function* () {
        const slot = yield* openSlot
        const rank = (offered: ReadonlyArray<BackendSnapshot>) =>
          router.route(routingRequestOf(procedure, "write", ctx), offered)
        const candidates = yield* Scope.provide(
          slot.call.reserveRanked((plan) =>
            plan((all) => {
              const offered = snapshotsAmong(all, among)
              const [others, leading] = Array.partition(offered, (snapshot) =>
                Array.contains(first, snapshot.id) ? Result.succeed(snapshot) : Result.fail(snapshot)
              )
              return Array.isReadonlyArrayEmpty(leading)
                ? rank(offered)
                : Effect.matchEffect(rank(leading), {
                    onFailure: () => rank(offered),
                    onSuccess: (ranked) =>
                      Effect.match(rank(others), {
                        onFailure: () => ranked,
                        onSuccess: (after) => Array.appendAll(ranked, after)
                      })
                  })
            })
          ),
          slot.first
        )
        return yield* runEffectWithFailover({
          call: { procedure },
          candidates,
          breaker,
          circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
          shouldFailover,
          hooks,
          run: (backendId, stepIndex) =>
            Effect.scoped(
              Effect.gen(function* () {
                yield* takeSlot(slot, backendId, stepIndex)
                const handle = yield* leaseForCall(backends, backendId)
                return yield* run(handle, backendId)
              })
            ),
          onAttemptFailure: (_backendId, stepIndex) => closeFirst(slot, stepIndex)
        })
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
      return yield* emptyPool()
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
    yield* notifyRoute(procedure, id, Option.isSome(ctx.backendId))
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
    yield* notifyRoute(procedure, id, Option.isSome(ctx.backendId))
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
      return yield* emptyPool()
    }
    if (ids.length === 1) {
      return ids[0]
    }
    if (options.userdataBackend !== undefined) {
      return options.userdataBackend
    }
    return yield* new BackendRequired({ procedure: "RunTemplate", availableBackends: ids })
  })

  // What the files `sources` name need, from what the directory knows of
  // them. A file no backend in the pool holds is left to ComfyUI, as is every
  // file of a request too big to read.
  const fileNeeds = Effect.fnUntraced(function* (sources: FileSources): Effect.fn.Return<FileNeeds> {
    const files = options.storage === "local" ? filesNamedBy(sources) : Option.none()
    if (Option.isNone(files)) {
      return { copies: [], holders: Option.none(), unclear: Option.none() }
    }
    const refs = Array.dedupeWith(
      Array.map(files.value, (ref) => canonicalRef(ref)),
      (a: ImageRef, b: ImageRef) => a.type === b.type && a.subfolder === b.subfolder && a.filename === b.filename
    )
    const located = yield* Effect.forEach(refs, (ref) =>
      Effect.map(
        Effect.flatMap(directory.locateArtifact(ref), (holders) => Effect.filter(holders, (id) => backends.has(id))),
        (holders) => ({ ref, holders })
      )
    )
    const known = Array.filter(located, ({ holders }) => Array.isReadonlyArrayNonEmpty(holders))
    const fixed = Array.filter(known, ({ ref }) => ref.type !== "input")
    const holders = Array.reduce(fixed, Option.none<ReadonlyArray<BackendId>>(), (common, file) =>
      Option.some(
        Option.match(common, {
          onNone: () => file.holders,
          onSome: (ids) => Array.filter(ids, (id) => Array.contains(file.holders, id))
        })
      )
    )
    return {
      copies: Array.filterMap(known, ({ ref }) => (ref.type === "input" ? Result.succeed(ref) : Result.failVoid)),
      holders: Option.filter(holders, (ids) => Array.isReadonlyArrayNonEmpty(ids)),
      unclear: Array.findFirst(fixed, (file) => file.holders.length > 1)
    }
  })

  // The affinity key of the workflow a `RunTemplate` will run, from its
  // template described on one backend; none in a pool of one, where there is
  // nothing to choose. A backend without the template's model or uploaded
  // image cannot describe it, so the others are asked in turn. Best effort:
  // when none can, the backend that runs the template reports the problem.
  const describedAffinity = (
    payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>,
    ctx: RoutingMetadata
  ): Effect.Effect<Option.Option<string>> =>
    Effect.gen(function* () {
      const ids = yield* backends.ids
      if (ids.length < 2) {
        return Option.none<string>()
      }
      const candidates = yield* router.route(
        routingRequestOf("DescribeTemplate", "read", ctx),
        yield* backends.snapshots
      )
      const description = yield* runEffectWithFailover({
        call: { procedure: "DescribeTemplate" },
        candidates,
        breaker,
        circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
        shouldFailover: (error) => canFailoverRead(error) || Predicate.isTagged(error, "TemplateInvalid"),
        // `PoolHooks` report the caller's calls, not a read the pool makes for itself.
        hooks: Option.none(),
        run: (id) =>
          withBackend(backends, id, (handle) =>
            handle.procedures.DescribeTemplate({
              source: payload.source,
              settings: payload.settings,
              uploading: Record.keys(payload.uploads ?? {})
            })
          )
      })
      return extractTemplateAffinity(yield* PoolAffinity, description, payload.params ?? {})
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
    { call, first }: WriteSlot
  ): Effect.fn.Return<Placement, UnknownBackend | NoAvailableBackend> {
    const reservePrimary = (id: BackendId) => Scope.provide(call.reserve(id), first)
    if (promptId === undefined) {
      yield* reservePrimary(targetId)
      return { candidates: [targetId], existing: false, preserveExistingOwner: false, pinned }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = yield* directory.getOrReserve(promptId, Effect.succeed(targetId))
      if (!res.existing) {
        yield* reservePrimary(targetId).pipe(Effect.tapError(() => directory.release(promptId, targetId)))
        return { candidates: [targetId], existing: false, preserveExistingOwner: false, pinned }
      }
      if (res.backendId === targetId) {
        return { candidates: [targetId], existing: true, preserveExistingOwner: false, pinned }
      }
      if (!(yield* backends.has(res.backendId))) {
        yield* directory.evict(promptId, res.backendId)
        continue
      }
      if (!pinned) {
        return { candidates: [res.backendId], existing: true, preserveExistingOwner: false, pinned }
      }
      yield* reservePrimary(targetId)
      return { candidates: [targetId], existing: true, preserveExistingOwner: true, pinned }
    }
    yield* reservePrimary(targetId)
    return { candidates: [targetId], existing: true, preserveExistingOwner: true, pinned }
  })

  // Atomically resolves ranked candidates, checks/reserves `promptId` in
  // `PromptDirectory`, and reserves `candidates[0]`'s `inFlight` slot. Existing
  // `promptId` owners NEVER fail over to a second GPU.
  // A header's backend comes first, then a saved template's, and only then
  // the router, offered only the backends holding the outputs the write
  // loads when it loads any the pool knows of. Without a header, a new write
  // that loads an output several backends made one of is refused: it would run
  // with whichever picture the backend chosen has.
  const placeWrite = Effect.fnUntraced(function* ({
    ctx,
    hints,
    needs: { holders, unclear },
    procedure,
    promptId,
    slot
  }: {
    readonly procedure: string
    readonly ctx: RoutingMetadata
    readonly promptId: PromptId | undefined
    readonly hints: WriteHints
    readonly needs: FileNeeds
    readonly slot: WriteSlot
  }): Effect.fn.Return<Placement, UnknownBackend | NoAvailableBackend | BackendRequired> {
    if (Option.isSome(ctx.backendId)) {
      return yield* claimTargetedPlan(ctx.backendId.value, promptId, true, slot)
    }
    // A prompt id the pool already placed, on a backend still in the pool,
    // goes back there, so it needs neither the router's word nor a key. One
    // whose backend left is placed anew.
    const owner = promptId === undefined ? Option.none() : yield* directory.get(promptId)
    const placed = Option.isSome(owner) && (yield* backends.has(owner.value.backendId))
    if (!placed && Option.isSome(unclear)) {
      return yield* new BackendRequired({
        procedure,
        availableBackends: unclear.value.holders,
        file: unclear.value.ref
      })
    }
    if (hints.savedOn !== undefined) {
      // For a new prompt, the router still decides whether that backend may
      // take the write (its tags, health, capabilities): no other backend has
      // the template, so a refusal fails the write.
      if (!placed) {
        const snapshot = yield* backends.snapshot(hints.savedOn)
        yield* router.route(routingRequestOf(procedure, "write", ctx, hints.workflow), [snapshot])
      }
      return yield* claimTargetedPlan(hints.savedOn, promptId, false, slot)
    }

    const derived =
      !placed && Option.isNone(ctx.affinityKey) && router.usesAffinity === true && hints.affinity !== undefined
        ? yield* hints.affinity
        : Option.none<string>()
    const req = routingRequestOf(procedure, "write", ctx, hints.workflow, Option.getOrUndefined(derived))
    // No other backend has those outputs, so the router's refusal of every
    // one that has them fails the write.
    const rank = (all: ReadonlyArray<BackendSnapshot>) => router.route(req, snapshotsAmong(all, holders))
    if (promptId === undefined) {
      const candidates = yield* Scope.provide(
        slot.call.reserveRanked((plan) => plan((all) => rank(all))),
        slot.first
      )
      return { candidates, existing: false, preserveExistingOwner: false, pinned: false }
    }

    const reservePooledPrompt = Scope.provide(
      slot.call.reserveRanked((plan) =>
        Effect.gen(function* () {
          const rankedRef = yield* TxRef.make(Option.none<Array.NonEmptyReadonlyArray<BackendId>>())
          const first = yield* directory.getOrReserve(
            promptId,
            Effect.flatMap(
              plan((all) => rank(all)),
              (ranked) => Effect.as(TxRef.set(rankedRef, Option.some(ranked)), ranked[0])
            )
          )
          const ranked = yield* TxRef.get(rankedRef)
          return { first, ranked }
        })
      ),
      slot.first
    )

    const { first, ranked } = yield* reservePooledPrompt
    if (first.existing && (yield* backends.has(first.backendId))) {
      return {
        candidates: [first.backendId],
        existing: true,
        preserveExistingOwner: false,
        pinned: false
      }
    }
    if (!first.existing) {
      const candidates = Option.getOrElse(ranked, (): Array.NonEmptyReadonlyArray<BackendId> => [first.backendId])
      return { candidates, existing: false, preserveExistingOwner: false, pinned: false }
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
      pinned: false
    }
  })

  // Places the write, and lists the uploads each candidate must hold before
  // it is queued there.
  const claimWritePlan = Effect.fnUntraced(function* (
    procedure: string,
    ctx: RoutingMetadata,
    promptId: PromptId | undefined,
    hints: WriteHints
  ): Effect.fn.Return<WritePlan, UnknownBackend | NoAvailableBackend | BackendRequired, Scope.Scope> {
    const slot = yield* openSlot
    const needs = yield* fileNeeds(hints.files ?? {})
    const placement = yield* placeWrite({ procedure, ctx, promptId, hints, needs, slot })
    return { ...placement, slot, copies: needs.copies }
  })

  const runStream = <E>(
    procedure: string,
    promptId: PromptId | undefined,
    start: (handle: BackendHandle) => Stream.Stream<RunEvent, E>,
    hints: WriteHints
  ): Stream.Stream<
    RunEvent,
    E | UnknownBackend | NoAvailableBackend | BackendRequired | UploadNotCopied,
    RoutingContext
  > =>
    Stream.unwrap(
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        const openGate = yield* acquireQueueGate(promptId)
        const plan = yield* claimWritePlan(procedure, ctx, promptId, hints)

        const queued = yield* Ref.make(false)

        return runStreamWithFailover({
          call: { procedure, promptId },
          pinned: plan.pinned,
          candidates: plan.candidates,
          breaker,
          circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
          shouldFailover: (error) => canFailoverWrite(error),
          hooks,
          run: (backendId, stepIndex) =>
            Stream.unwrap(
              Effect.gen(function* () {
                yield* takeSlot(plan.slot, backendId, stepIndex, promptId)
                const handle = yield* leaseForCall(backends, backendId)
                yield* copyUploads(plan.copies, handle)
                return start(handle).pipe(
                  Stream.tap(
                    Effect.fnUntraced(function* (event) {
                      yield* recordRunEvent(backendId, event, stepIndex === 0 && plan.preserveExistingOwner)
                      if (RunEvent.guards.Queued(event)) {
                        yield* Ref.set(queued, true)
                        yield* plan.slot.call.queued(backendId)
                        yield* openGate
                      }
                    })
                  )
                )
              })
            ),
          onAttemptFailure: Effect.fnUntraced(function* (backendId, stepIndex, error) {
            yield* closeFirst(plan.slot, stepIndex)
            const isExisting = stepIndex === 0 && plan.existing
            if (promptId !== undefined && !isExisting && !(yield* Ref.get(queued)) && isPreQueueFailure(error)) {
              yield* directory.release(promptId, backendId)
            }
          })
        }).pipe(Stream.ensuring(openGate))
      })
    )

  // Backends that share a disk name an upload apart themselves.
  const storeUpload = <U extends Uploading, E>(
    id: BackendId,
    uploading: U,
    upload: SendUpload<U, E>
  ): Effect.Effect<ImageRef, E> =>
    options.storage === "local"
      ? uploader.store(id, uploading, upload)
      : Effect.tap(upload(uploading), (uploaded) => directory.recordArtifact(uploaded, id))

  const storeImage = (handle: BackendHandle, uploading: Rpc.Payload<typeof ComfyRpcs.UploadImage>) =>
    storeUpload(handle.id, uploading, (named) => handle.procedures.UploadImage(named))

  const storeMask = (handle: BackendHandle, uploading: Rpc.Payload<typeof ComfyRpcs.UploadMask>) =>
    storeUpload(handle.id, uploading, (named) => handle.procedures.UploadMask(named))

  const holderOfOriginal = Effect.fnUntraced(function* (original: ImageRef) {
    if (original.type !== "input" || original.backend !== undefined) {
      return yield* findMaker(backends, directory, "UploadMask", original, breaker)
    }
    // Of several backends with a copy, one that takes work comes first.
    const snapshots = yield* backends.snapshots
    const known = Array.getSomes(
      Array.map(yield* directory.locateArtifact(original), (id) =>
        Array.findFirst(snapshots, (snapshot) => snapshot.id === id)
      )
    )
    return Array.isReadonlyArrayNonEmpty(known)
      ? Option.getOrElse(
          Array.findFirst(known, (snapshot) => isReadyBackend(snapshot)),
          () => known[0]
        ).id
      : (yield* findImage(backends, directory, original, breaker)).backendId
  })

  // An asset's file is loaded by runs as an upload is, so the pool notes who
  // holds it: under local storage, a run on another backend gets it copied.
  // ComfyUI names a file after its bytes, so no copy can replace another file.
  const recordAsset = <A extends Pick<Asset, "previewId" | "previewUrl">, E>(
    id: BackendId,
    made: Effect.Effect<A, E>
  ): Effect.Effect<A, E> =>
    Effect.tap(made, (asset) =>
      Option.match(assetFile(asset), {
        onNone: () => Effect.void,
        onSome: (ref) => directory.recordArtifact(ref, id)
      })
    )

  // Runs a call about one asset on the backend that has its record.
  const onAssetHolder = Effect.fnUntraced(function* <A, E>(
    assetId: AssetId,
    run: (handle: BackendHandle) => Effect.Effect<A, E>
  ) {
    const direct = yield* pinnedOrSole(yield* RoutingContext)
    const holder = Option.isSome(direct) ? direct.value : (yield* findAsset(backends, assetId, breaker)).backendId
    return yield* withGuardedBackend(backends, breaker, holder, (handle) => run(handle))
  })

  // An asset and its preview are records of one backend, so an asset made with
  // a preview is made there. A preview no backend has is left for ComfyUI to
  // refuse.
  const previewHolder = (previewId: AssetId | undefined) =>
    previewId === undefined
      ? Effect.succeedNone
      : findAsset(backends, previewId, breaker).pipe(
          Effect.map(({ backendId }) => Option.some([backendId])),
          Effect.catchTag(["AssetNotFound", "AssetRefused", "AssetsDisabled"], () => Effect.succeedNone),
          Effect.catchTag("ComfyRequestError", (error) => (isNotFound(error) ? Effect.succeedNone : Effect.fail(error)))
        )

  return withCallDetails<PoolError, RoutingContext>({
    // --- System & discovery ---

    GetSystemStats: () => runSingle("GetSystemStats", (handle) => handle.procedures.GetSystemStats(undefined), true),

    // Each server has its own flags (an upload limit, a feature one has and
    // another lacks), so a pool of several asks which backend to read.
    GetFeatures: () => runSingle("GetFeatures", (handle) => handle.procedures.GetFeatures(undefined), true),

    GetObjectInfo: Effect.fnUntraced(function* ({ nodeClass }: { readonly nodeClass?: string | undefined }) {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        const id = ctx.backendId.value
        yield* notifyRoute("GetObjectInfo", id, true)
        const key = yield* internalsOf(backends).circuitKeyFor(id)
        const info = yield* withGuardedBackend(backends, breaker, id, (handle) =>
          handle.procedures.GetObjectInfo({ nodeClass })
        )
        if (nodeClass === undefined) {
          yield* internalsOf(backends).reportCapabilities(id, Record.keys(info), key)
        }
        return info
      }
      const candidates = yield* router.route(routingRequestOf("GetObjectInfo", "read", ctx), yield* backends.snapshots)
      const primary = yield* runEffectWithFailover({
        call: { procedure: "GetObjectInfo" },
        candidates,
        breaker,
        circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
        shouldFailover: (error) => canFailoverRead(error),
        hooks,
        run: (id) =>
          Effect.flatMap(internalsOf(backends).circuitKeyFor(id), (key) =>
            withCallBackend(backends, id, (handle) =>
              Effect.map(handle.procedures.GetObjectInfo({ nodeClass }), (info) => ({ id, key, info }))
            )
          )
      })
      if (nodeClass === undefined) {
        yield* internalsOf(backends).reportCapabilities(primary.id, Record.keys(primary.info), primary.key)
      }
      if (nodeClass === undefined || !Record.isEmptyReadonlyRecord(primary.info)) {
        return primary.info
      }
      // Backends differ in their node packs, and one out of use may have the class too.
      const others = Array.filter(
        yield* backends.snapshots,
        ({ id, tags }) => id !== primary.id && hasAllTags(tags, ctx.tags)
      )
      const found = yield* search(
        backends,
        breaker,
        Array.map(others, ({ id }) => id),
        (handle) =>
          Effect.map(handle.procedures.GetObjectInfo({ nodeClass }), (info) =>
            Record.isEmptyReadonlyRecord(info) ? Result.fail(info) : Result.succeed(info)
          )
      )
      return Result.isSuccess(found) ? yield* answerFrom(found.success) : primary.info
    }),

    SearchNodes: (asked: Rpc.Payload<typeof ComfyRpcs.SearchNodes>) =>
      askOneOr(
        (handle) => handle.procedures.SearchNodes(asked),
        askEach(
          (handle) => handle.procedures.SearchNodes({ ...asked, limit: 100_000 }),
          (all) => mergeNodeSummaries(all, asked)
        )
      ),

    SuggestNodes: (asked: Rpc.Payload<typeof ComfyRpcs.SuggestNodes>) =>
      askOneOr((handle) => handle.procedures.SuggestNodes(asked), findSuggestions(backends, asked, breaker)),

    GetNodeReplacements: () =>
      fanOutMerged(
        (handle) => handle.procedures.GetNodeReplacements(undefined),
        (all) => mergeNodeReplacements(all)
      ),

    ListModelFolders: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListModelFolders(undefined),
        (all) => mergeNames(all)
      ),

    ListModels: ({ folder }: { readonly folder: string }) =>
      fanOutMerged(
        (handle) => handle.procedures.ListModels({ folder }),
        (all) => mergeNames(all)
      ),

    GetModelMetadata: (model: Rpc.Payload<typeof ComfyRpcs.GetModelMetadata>) =>
      askOneOr((handle) => handle.procedures.GetModelMetadata(model), findModelMetadata(backends, model, breaker)),

    ListEmbeddings: () =>
      fanOutMerged(
        (handle) => handle.procedures.ListEmbeddings(undefined),
        (all) => mergeNames(all)
      ),

    ListTemplates: () => listTemplates,

    // Over the merged gallery: how well a workflow fits depends on the others.
    SearchTemplates: (asked: Rpc.Payload<typeof ComfyRpcs.SearchTemplates>) =>
      Effect.map(listTemplates, (gallery) => searchTemplates(gallery, asked)),

    // --- Queue & execution ---

    QueuePrompt: (queueing: Rpc.Payload<typeof ComfyRpcs.QueuePrompt>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const openGate = yield* acquireQueueGate(queueing.promptId)
          const plan = yield* claimWritePlan("QueuePrompt", ctx, queueing.promptId, {
            workflow: queueing.workflow,
            files: { workflow: queueing.workflow }
          })

          const queued = yield* runEffectWithFailover({
            call: { procedure: "QueuePrompt", promptId: queueing.promptId },
            pinned: plan.pinned,
            candidates: plan.candidates,
            breaker,
            circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
            shouldFailover: (error) => canFailoverWrite(error),
            hooks,
            run: (backendId, stepIndex) =>
              Effect.scoped(
                Effect.gen(function* () {
                  yield* takeSlot(plan.slot, backendId, stepIndex, queueing.promptId)
                  const handle = yield* leaseForCall(backends, backendId)
                  yield* copyUploads(plan.copies, handle)
                  const result = yield* handle.procedures.QueuePrompt(queueing)
                  yield* internalsOf(backends).countQueued(backendId)
                  if (!(stepIndex === 0 && plan.preserveExistingOwner)) {
                    yield* directory.set(result.promptId, { backendId, uncertain: false })
                  }
                  return result
                })
              ),
            onAttemptFailure: Effect.fnUntraced(function* (backendId, stepIndex, error) {
              yield* closeFirst(plan.slot, stepIndex)
              const isExisting = stepIndex === 0 && plan.existing
              if (queueing.promptId !== undefined && !isExisting && isPreQueueFailure(error)) {
                yield* directory.release(queueing.promptId, backendId)
              }
            })
          })
          yield* openGate
          return queued
        })
      ),

    GetQueue: () =>
      fanOutMerged(
        (handle) => readQueue(handle),
        (all) => mergeQueues(all)
      ),

    CancelQueued: ({ promptIds }: { readonly promptIds: ReadonlyArray<PromptId> }) =>
      dispatchByPromptIds(promptIds, (handle, batch) => handle.procedures.CancelQueued({ promptIds: batch })),

    ClearQueue: () => runSingle("ClearQueue", (handle) => handle.procedures.ClearQueue(undefined)),

    Interrupt: (target: Rpc.Payload<typeof ComfyRpcs.Interrupt>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          yield* withGuardedBackend(backends, breaker, ctx.backendId.value, (handle) =>
            handle.procedures.Interrupt(target)
          )
          return
        }
        if (target.promptId === undefined) {
          const id = yield* singleOrRequire("Interrupt", ctx)
          yield* withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.Interrupt(target))
          return
        }
        const owner = yield* prompts.backendOf(target.promptId)
        if (Option.isSome(owner)) {
          yield* withGuardedBackend(backends, breaker, owner.value, (handle) =>
            handle.procedures.Interrupt(target)
          ).pipe(Effect.catchTag("UnknownBackend", () => Effect.void))
        }
      }),

    FreeMemory: (payload: Rpc.Payload<typeof ComfyRpcs.FreeMemory>) =>
      runSingle("FreeMemory", (handle) => handle.procedures.FreeMemory(payload)),

    Run: (payload: Rpc.Payload<typeof ComfyRpcs.Run>) =>
      runStream("Run", payload.promptId, (handle) => handle.procedures.Run(payload), {
        workflow: payload.workflow,
        files: { workflow: payload.workflow }
      }),

    WatchPrompt: (payload: Rpc.Payload<typeof ComfyRpcs.WatchPrompt>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          const id = Option.isSome(ctx.backendId)
            ? ctx.backendId.value
            : yield* Effect.flatMap(prompts.backendOf(payload.promptId), (found) =>
                Effect.fromOption(found).pipe(Effect.mapError(() => new PromptNotFound({ promptId: payload.promptId })))
              )
          const key = yield* internalsOf(backends).circuitKeyFor(id)
          // Acquire lazily inside the guarded stream so an open circuit fails fast without building a LayerMap entry.
          return guardStreamOpenMapped(
            breaker,
            key,
            Stream.unwrap(Effect.map(leaseForCall(backends, id), (handle) => handle.procedures.WatchPrompt(payload)))
          ).pipe(Stream.tap((event) => recordRunEvent(id, event)))
        })
      ),

    QueueStatus: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          if (Option.isSome(ctx.backendId)) {
            const handle = yield* leaseForCall(backends, ctx.backendId.value)
            return handle.procedures.QueueStatus(undefined)
          }
          yield* nameBackends(yield* backends.ids)
          return mergeQueueStatusStreams(backends, (queues) => mergeQueueMap(queues), Wire.sameQueue)
        })
      ),

    Events: (payload: Rpc.Payload<typeof ComfyRpcs.Events>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          if (Option.isSome(ctx.backendId)) {
            const handle = yield* leaseForCall(backends, ctx.backendId.value)
            return handle.procedures.Events(payload)
          }
          yield* nameBackends(yield* backends.ids)
          return mergeEventStreams(backends, payload, (_id, event) => event)
        })
      ),

    // The log of several servers interleaved would cut each one's lines
    // apart (ComfyUI sends a write as it comes, not a line), so a pool of
    // several asks for the backend to follow.
    SubscribeLogs: (payload: Rpc.Payload<typeof ComfyRpcs.SubscribeLogs>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const id = yield* singleOrRequire("SubscribeLogs", yield* RoutingContext)
          const handle = yield* leaseForCall(backends, id)
          return handle.procedures.SubscribeLogs(payload)
        })
      ),

    // --- History & jobs ---

    GetHistory: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.GetHistory>) {
      const { backendId } = yield* RoutingContext
      if (payload.promptId !== undefined && Option.isNone(backendId)) {
        const found = yield* prompts.historyOf(payload.promptId)
        return Option.isSome(found) ? (yield* answerFrom(found.value)).history : []
      }
      return yield* fanOutMerged(
        (handle) => readHistory(handle, payload),
        (all) => mergeHistoryFair(all, ({ promptId }) => promptId, payload.maxItems)
      )
    }),

    // A page past the first depends on how every backend's jobs interleave,
    // which one backend's offset cannot give.
    ListJobs: (asked: Rpc.Payload<typeof ComfyRpcs.ListJobs>) =>
      (asked.offset ?? 0) > 0
        ? runSingle("ListJobs", (handle) => readJobs(handle, asked))
        : fanOutMerged(
            (handle) => readJobs(handle, asked),
            (all) => mergeJobs(all, asked)
          ),

    GetJob: Effect.fnUntraced(function* (asked: Rpc.Payload<typeof ComfyRpcs.GetJob>) {
      const { backendId } = yield* RoutingContext
      if (Option.isSome(backendId)) {
        return yield* withGuardedBackend(backends, breaker, backendId.value, (handle) => readJob(handle, asked))
      }
      const found = yield* prompts.askOwner(asked.promptId, (handle) =>
        readJob(handle, asked).pipe(
          Effect.asSome,
          Effect.catchTag("PromptNotFound", () => Effect.succeedNone)
        )
      )
      return Option.isSome(found) ? yield* answerFrom(found.value) : yield* new PromptNotFound(asked)
    }),

    DeleteHistory: ({ promptIds }: { readonly promptIds: ReadonlyArray<PromptId> }) =>
      dispatchByPromptIds(promptIds, (handle, batch) => handle.procedures.DeleteHistory({ promptIds: batch })),

    ClearHistory: () => runSingle("ClearHistory", (handle) => handle.procedures.ClearHistory(undefined)),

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

    GetImageStream: (ref: Rpc.Payload<typeof ComfyRpcs.GetImageStream>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ctx = yield* RoutingContext
          if (Option.isSome(ctx.backendId)) {
            return streamFromBackend(backends, breaker, ctx.backendId.value, ref)
          }
          if (options.storage === "shared") {
            const candidates = yield* router.route(
              routingRequestOf("GetImageStream", "read", ctx),
              yield* backends.snapshots
            )
            // A backend that fails before the first chunk hands the read to
            // the next; one that breaks off later fails the stream, since its
            // bytes have reached the caller.
            return runStreamWithFailover({
              call: { procedure: "GetImageStream" },
              candidates,
              breaker,
              circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
              shouldFailover: (error) => canFailoverRead(error),
              hooks,
              run: (id) =>
                Stream.unwrap(
                  Effect.map(leaseForCall(backends, id), (handle) => handle.procedures.GetImageStream(ref))
                ),
              onAttemptFailure: () => Effect.void
            })
          }
          return locateImageStream(backends, directory, ref, breaker)
        })
      ),

    UploadImage: (uploading: Rpc.Payload<typeof ComfyRpcs.UploadImage>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        if (Option.isSome(ctx.backendId)) {
          const id = ctx.backendId.value
          yield* notifyRoute("UploadImage", id, true)
          return yield* withGuardedBackend(backends, breaker, id, (handle) => storeImage(handle, uploading))
        }
        // A backend that has a file of the name compares the two, and keeps
        // the name for the same bytes. When none takes work, another stores it.
        const holders =
          options.storage === "local" && keepsNames(uploading)
            ? yield* uploader.holdersOf(requestedFile(uploading))
            : []
        return yield* Array.isReadonlyArrayNonEmpty(holders)
          ? runPooledWrite("UploadImage", ctx, (handle) => storeImage(handle, uploading), {
              first: holders,
              shouldFailover: (error) => canFailoverRead(error)
            })
          : runPooledWrite("UploadImage", ctx, (handle) => storeImage(handle, uploading))
      }),

    UploadMask: (uploading: Rpc.Payload<typeof ComfyRpcs.UploadMask>) =>
      Effect.gen(function* () {
        const ctx = yield* RoutingContext
        // A pool of one has nowhere else to send it, so it checks no more
        // than a direct client does.
        const direct = yield* pinnedOrSole(ctx)
        if (Option.isSome(direct)) {
          yield* notifyRoute("UploadMask", direct.value, Option.isSome(ctx.backendId))
          return yield* withGuardedBackend(backends, breaker, direct.value, (handle) => storeMask(handle, uploading))
        }
        // ComfyUI answers a mask upload whose original it lacks with 200 and
        // a reference, writing nothing, so under local storage the mask goes
        // where the original is, found by downloading it when the directory
        // has no record (a pool restarted, an image that came another way).
        // A record the backend no longer matches still sends it there. The
        // original can be a run's output, which is on the backend that made it.
        if (options.storage === "local") {
          const owner = yield* holderOfOriginal(uploading.originalRef)
          yield* notifyRoute("UploadMask", owner, false)
          return yield* withGuardedBackend(backends, breaker, owner, (handle) => storeMask(handle, uploading))
        }
        return yield* runPooledWrite("UploadMask", ctx, (handle) => storeMask(handle, uploading))
      }),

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
          const start = (handle: BackendHandle) =>
            Stream.provideService(handle.procedures.RunTemplate(payload), StoreUpload, (uploading, upload) =>
              storeUpload(handle.id, uploading, upload)
            )
          return runStream("RunTemplate", payload.promptId, (handle) => start(handle), {
            savedOn,
            // An inline workflow and the params may name files uploaded earlier;
            // `uploads` go with the run to its backend, which stores them.
            files: {
              params: payload.params,
              workflow: TemplateSource.guards.Inline(payload.source) ? payload.source.workflow : undefined
            },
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
      ),

    MoveWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.MoveWorkflow>) =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataWrite("MoveWorkflow", ctx, (handle) => handle.procedures.MoveWorkflow(payload))
      ),

    DeleteWorkflow: (payload: Rpc.Payload<typeof ComfyRpcs.DeleteWorkflow>) =>
      Effect.flatMap(RoutingContext, (ctx) =>
        runUserdataWrite("DeleteWorkflow", ctx, (handle) => handle.procedures.DeleteWorkflow(payload))
      ),

    // --- Assets ---
    //
    // Each backend has a database of its own, whatever the pool's storage.

    // As for `ListJobs`, only the first page can be merged; a cursor is of
    // one backend's listing.
    ListAssets: (asked: Rpc.Payload<typeof ComfyRpcs.ListAssets>) =>
      asked.after !== undefined || (asked.offset ?? 0) > 0
        ? runSingle("ListAssets", (handle) => handle.procedures.ListAssets(asked))
        : fanOutMerged(
            (handle) => handle.procedures.ListAssets(asked),
            (all) => mergeAssets(all, asked)
          ),

    GetAsset: ({ id }: Rpc.Payload<typeof ComfyRpcs.GetAsset>) =>
      askOneOr(
        (handle) => handle.procedures.GetAsset({ id }),
        Effect.flatMap(findAsset(backends, id, breaker), (found) => answerFrom(found))
      ),

    GetAssetContent: ({ id }: Rpc.Payload<typeof ComfyRpcs.GetAssetContent>) =>
      onAssetHolder(id, (handle) => handle.procedures.GetAssetContent({ id })),

    GetAssetContentStream: ({ id }: Rpc.Payload<typeof ComfyRpcs.GetAssetContentStream>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const direct = yield* pinnedOrSole(yield* RoutingContext)
          const holder = Option.isSome(direct) ? direct.value : (yield* findAsset(backends, id, breaker)).backendId
          return guardStreamOpenMapped(
            breaker,
            yield* internalsOf(backends).circuitKeyFor(holder),
            Stream.unwrap(
              Effect.map(leaseForCall(backends, holder), (handle) => handle.procedures.GetAssetContentStream({ id }))
            )
          )
        })
      ),

    HasAssetHash: ({ hash }: Rpc.Payload<typeof ComfyRpcs.HasAssetHash>) =>
      askOneOr((handle) => handle.procedures.HasAssetHash({ hash }), hasAssetHash(backends, hash, breaker)),

    UploadAsset: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.UploadAsset>) {
      const ctx = yield* RoutingContext
      const upload = (handle: BackendHandle, id: BackendId) => recordAsset(id, handle.procedures.UploadAsset(payload))
      if (Option.isSome(ctx.backendId)) {
        const id = ctx.backendId.value
        yield* notifyRoute("UploadAsset", id, true)
        return yield* withGuardedBackend(backends, breaker, id, (handle) => upload(handle, id))
      }
      const ids = yield* backends.ids
      const among = ids.length > 1 ? yield* previewHolder(payload.previewId) : Option.none()
      return yield* runPooledWrite("UploadAsset", ctx, (handle, id) => upload(handle, id), { among })
    }),

    // The bytes are on the backends that say they have the hash, so the asset
    // is made on one of those.
    CreateAssetFromHash: Effect.fnUntraced(function* (payload: Rpc.Payload<typeof ComfyRpcs.CreateAssetFromHash>) {
      const ctx = yield* RoutingContext
      const create = (handle: BackendHandle, id: BackendId) =>
        recordAsset(id, handle.procedures.CreateAssetFromHash(payload))
      if (Option.isSome(ctx.backendId)) {
        const id = ctx.backendId.value
        yield* notifyRoute("CreateAssetFromHash", id, true)
        return yield* withGuardedBackend(backends, breaker, id, (handle) => create(handle, id))
      }
      const ids = yield* backends.ids
      if (ids.length <= 1) {
        return yield* runPooledWrite("CreateAssetFromHash", ctx, (handle, id) => create(handle, id))
      }
      const having = yield* findHashHolders(backends, payload.hash, breaker)
      const withPreview = Option.filter(
        Option.map(yield* previewHolder(payload.previewId), (previewIds) => Array.intersection(having, previewIds)),
        (matched) => Array.isReadonlyArrayNonEmpty(matched)
      )
      return yield* runPooledWrite("CreateAssetFromHash", ctx, (handle, id) => create(handle, id), {
        among: Option.orElse(withPreview, () => Option.some(having)),
        shouldFailover: (error) => canFailoverWrite(error) || Predicate.isTagged(error, "AssetBlobNotFound")
      })
    }),

    UpdateAsset: (payload: Rpc.Payload<typeof ComfyRpcs.UpdateAsset>) =>
      onAssetHolder(payload.id, (handle) => handle.procedures.UpdateAsset(payload)),

    DeleteAsset: (payload: Rpc.Payload<typeof ComfyRpcs.DeleteAsset>) =>
      onAssetHolder(payload.id, (handle) => handle.procedures.DeleteAsset(payload)),

    ListAssetTags: (asked: Rpc.Payload<typeof ComfyRpcs.ListAssetTags>) =>
      askOneOr(
        (handle) => handle.procedures.ListAssetTags(asked),
        askEach(
          (handle) => allTags(handle, asked),
          (all) => mergeAssetTags(all, asked)
        )
      ),

    // A tag that is just outside `limit` on each backend can be within it for
    // the pool, so each is asked for all that ComfyUI gives at once.
    RefineAssetTags: (asked: Rpc.Payload<typeof ComfyRpcs.RefineAssetTags>) =>
      askOneOr(
        (handle) => handle.procedures.RefineAssetTags(asked),
        askEach(
          (handle) => handle.procedures.RefineAssetTags({ ...asked, limit: maxTagsPage }),
          (all) => mergeRefinedAssetTags(all, asked)
        )
      ),

    AddAssetTags: (payload: Rpc.Payload<typeof ComfyRpcs.AddAssetTags>) =>
      onAssetHolder(payload.id, (handle) => handle.procedures.AddAssetTags(payload)),

    RemoveAssetTags: (payload: Rpc.Payload<typeof ComfyRpcs.RemoveAssetTags>) =>
      onAssetHolder(payload.id, (handle) => handle.procedures.RemoveAssetTags(payload))
  })
}

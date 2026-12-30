/**
 * Dispatches every `ComfyRpcs` procedure across a `ComfyBackends` pool. Each
 * one follows a routing policy: the one backend it can go to (`single`,
 * `onAssetHolder`), all of them (`fanOut`), the one that has something
 * (`locate`), or the backends that `ComfyRouter` ranks, with failover
 * (`routedRead`, `routedWrite`). `promptWrite` is what the three that queue a
 * prompt share, and what keeps one from running twice.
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
import { forCallers } from "../../internal/checkWorkflow.ts"
import { orNoOriginal, StoreUpload, type Uploading } from "../../internal/files.ts"
import { searchTemplates } from "../../internal/templateSearch.ts"
import * as Wire from "../../internal/wire.ts"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import * as Workflow from "../../workflow/Workflow.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import type { ComfyRouter } from "../ComfyRouter.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, type PoolError, UnknownBackend } from "../PoolError.ts"
import { RoutingContext } from "../PoolRouting.ts"
import type * as PoolAffinity from "../PoolAffinity.ts"
import type { BackendId, BackendSnapshot, StorageMode } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { extractTemplateAffinity } from "./affinity.ts"
import type { PooledCall, Rank } from "./calls.ts"
import { makeIndexer } from "./dispatchIndex.ts"
import {
  dedupeGallery,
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
import { canFailoverRead, canFailoverWrite, isPreQueueFailure, makeFailover } from "./failover.ts"
import {
  answerFrom,
  assetMisses,
  emptyPool,
  makeScatter,
  type Misses,
  modelMisses,
  nameBackends,
  slotMisses
} from "./scatter.ts"
import { hasAllTags, isReadyBackend } from "./eligibility.ts"
import type { Listeners } from "./hooks.ts"
import { lackedBy } from "./lacking.ts"
import { COPY_CONCURRENCY, makeCopier, type Upload } from "./replicate.ts"
import { makePromptLookup } from "./promptLookup.ts"
import { reportOnlyRoute } from "./routeReport.ts"
import { keepsNames, makeUploader, requestedFile, type SendUpload } from "./uploadNames.ts"
import { type FileSources, filesNamedBy, isAskedFor } from "./uploads.ts"
import { internalsOf } from "./backendInternals.ts"

export { mergeEventStreams, mergeHistoryFair, mergeQueueStatusStreams }

/** Collaborators and storage policy controlling pooled RPC dispatch. */
export interface DispatchOptions {
  readonly storage: StorageMode
  readonly userdataBackend: BackendId | "shared" | undefined
  readonly router: ComfyRouter
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly hooks: Listeners
}

type Ask<A, E> = (handle: BackendHandle) => Effect.Effect<A, E>

/** Where a write goes. It holds a slot of the backend that runs it, for as long as that one does. */
interface Claim {
  readonly call: PooledCall
  /** Whom to try, first to last. The first has a slot already, unless it is the prompt's owner of before. */
  readonly candidates: Array.NonEmptyReadonlyArray<BackendId>
  /** Holds the slot of the candidate that is tried now, until the attempt ends. */
  readonly takeSlot: (id: BackendId) => Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope>
  /** Gives back the first candidate's slot, before another is tried. */
  readonly freeFirst: Effect.Effect<void>
  /** Whether the prompt had an owner, which then is the only candidate, or `ownedElsewhere`. */
  readonly existing: boolean
  /** Whether the caller names another backend than the prompt's owner, which stays its owner. */
  readonly ownedElsewhere: boolean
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
  readonly copies: ReadonlyArray<Upload>
  /**
   * The backends in the pool that hold every output or temp file the write
   * names and the pool knows of. Those are not copied: written into another
   * backend's output folder, a file would replace that backend's own output
   * of the same name. None when the write names no such file, or no backend
   * holds them all.
   */
  readonly holders: Option.Option<Array.NonEmptyReadonlyArray<BackendId>>
  /**
   * A file the write names that is another one on each of several backends, or
   * may be: an output they each made one of, or an upload the pool has no record
   * of. The name does not say which, so only a pinned backend may load it.
   */
  readonly unclear: Option.Option<Upload>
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
  readonly affinity?:
    | ((config: PoolAffinity.Config) => Effect.Effect<Option.Option<string>, never, RoutingContext>)
    | undefined
}

/** What limits where a write goes, besides the router. */
interface WriteLimits {
  /** The only backends the router is offered. */
  readonly among?: Option.Option<ReadonlyArray<BackendId>>
  /** Those to try before the others that the router ranks. */
  readonly first?: ReadonlyArray<BackendId>
  /** Which failures did nothing, so that another backend may try. */
  readonly shouldFailover?: (error: unknown) => boolean
}

// The settings an editor's workflow carries, unless they can't be read: the backend that runs it says what is wrong.
const ownSettings = (workflow: Workflow.Workflow | undefined) =>
  workflow !== undefined && Workflow.isEditor(workflow)
    ? EditorWorkflow.settings(workflow).pipe(
        Effect.map((found) => Option.getOrUndefined(found)),
        Effect.orElseSucceed(() => undefined)
      )
    : Effect.undefined

// The backends a write may go to, when only some can take it.
const snapshotsAmong = (
  all: ReadonlyArray<BackendSnapshot>,
  among: Option.Option<ReadonlyArray<BackendId>>
): ReadonlyArray<BackendSnapshot> =>
  Option.match(among, {
    onNone: () => all,
    onSome: (ids) => Array.filter(all, (snapshot) => Array.contains(ids, snapshot.id))
  })

// The one backend that can take a write, as it is now.
const snapshotOf = (
  all: ReadonlyArray<BackendSnapshot>,
  id: BackendId
): Effect.Effect<BackendSnapshot, UnknownBackend> =>
  Effect.mapError(
    Effect.fromOption(Array.findFirst(all, (snapshot) => snapshot.id === id)),
    () => new UnknownBackend({ backendId: id })
  )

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
 * Builds the `PooledRpcs` handlers that route every `ComfyRpcs` procedure
 * across the backends, by the `RoutingContext` of the call. A write invalidates
 * `ReactivityKeys` where it is done, in the backend's own procedures, so
 * nothing here does.
 */
export const makeHandlers = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory,
  { breaker, hooks, router, storage, userdataBackend }: DispatchOptions
) => {
  const internals = internalsOf(backends)
  const scatter = makeScatter(backends, directory, breaker)
  const {
    findAsset,
    findFirst,
    guardedStreamOf,
    holdersOf,
    knownHolders,
    leaseForCall,
    search,
    streamOf,
    withGuardedBackend
  } = scatter
  const { failover, failoverStream } = makeFailover(scatter, hooks)
  const copyUploads = makeCopier(backends, directory, scatter)
  const storeApart = makeUploader(backends, directory, scatter)
  const { readHistory, readJob, readJobs, readQueue, recordRunEvent } = makeIndexer(backends, directory)
  const prompts = makePromptLookup(backends, directory, scatter)

  // --- Routing policies ---

  const pinned = Effect.map(RoutingContext, ({ backendId }) => backendId)

  // The backend the call names, or the only one there is.
  const pinnedOrSole = Effect.gen(function* () {
    const ids = yield* backends.ids
    return Option.orElse(yield* pinned, () => (ids.length === 1 ? Array.head(ids) : Option.none()))
  })

  // The same for a call that only one backend can take: in a pool of several,
  // `otherwise`, or the caller has to say which.
  const oneBackend = Effect.fnUntraced(function* (procedure: string, otherwise?: BackendId) {
    const one = yield* pinnedOrSole
    if (Option.isSome(one)) {
      return one.value
    }
    const ids = yield* backends.ids
    if (!Array.isReadonlyArrayNonEmpty(ids)) {
      return yield* emptyPool()
    }
    return otherwise ?? (yield* new BackendRequired({ procedure, availableBackends: ids }))
  })

  // The same for a call about the backend itself, which may empty its queue: it
  // is for the only one with the tags the call asks for.
  const oneTagged = Effect.fnUntraced(function* (procedure: string) {
    const { backendId, tags } = yield* RoutingContext
    if (Option.isSome(backendId) || Array.isReadonlyArrayEmpty(tags)) {
      return yield* oneBackend(procedure)
    }
    const all = yield* backends.snapshots
    const tagged = Array.filter(all, (each) => hasAllTags(each.tags, tags))
    if (!Array.isReadonlyArrayNonEmpty(tagged)) {
      const reason = NoBackendReason.cases.NoMatchingTags.make({ requiredTags: tags })
      return yield* new NoAvailableBackend({ reason, backendIds: Array.map(all, ({ id }) => id) })
    }
    return tagged.length === 1
      ? tagged[0].id
      : yield* new BackendRequired({ procedure, availableBackends: Array.map(tagged, ({ id }) => id) })
  })

  // Sends a call to the one backend it can go to, and reports that. `failover`
  // reports one that others may take.
  const sendTo = <A, E>(
    procedure: string,
    id: BackendId,
    run: (handle: BackendHandle, key: string) => Effect.Effect<A, E>
  ) =>
    Effect.gen(function* () {
      yield* reportOnlyRoute(hooks, { procedure, backendId: id, pinned: Option.isSome(yield* pinned) })
      return yield* withGuardedBackend(id, run)
    })

  const single = <A, E>(procedure: string, run: Ask<A, E>) =>
    Effect.flatMap(oneTagged(procedure), (id) => withGuardedBackend(id, run))

  const reportedSingle = <A, E>(procedure: string, run: Ask<A, E>) =>
    Effect.flatMap(oneTagged(procedure), (id) => sendTo(procedure, id, run))

  // A page past the first of a list. The first is merged of every backend's,
  // whatever the tags, and no backend's offset says how those interleave.
  const laterPage = <A, E>(procedure: string, run: Ask<A, E>) =>
    Effect.flatMap(oneBackend(procedure), (id) => withGuardedBackend(id, run))

  // Asks the backend that `one` gives, or else `otherwise` is the answer.
  const askOr =
    (one: typeof pinned) =>
    <A, E, E2>(ask: Ask<A, E>, otherwise: Effect.Effect<A, E2, RoutingContext>) =>
      Effect.flatMap(one, (id): Effect.Effect<A, E | E2 | UnknownBackend | NoAvailableBackend, RoutingContext> =>
        Option.isSome(id) ? withGuardedBackend(id.value, (handle) => ask(handle)) : otherwise
      )
  const pinnedOr = askOr(pinned)
  const oneOr = askOr(pinnedOrSole)

  // `fanOut` for a call whose merged answer needs more of each backend than was asked for.
  const fanOutWide = <A, B, E, E2>(ask: Ask<A, E>, each: Ask<B, E2>, merge: (all: ReadonlyArray<B>) => A) =>
    oneOr(
      ask,
      Effect.map(scatter.fanOutRead(each), (answers) => merge(Array.map(answers, ({ value }) => value)))
    )

  // The answers of all backends, as one.
  const fanOut = <A, E>(ask: Ask<A, E>, merge: (all: ReadonlyArray<A>) => A) => fanOutWide(ask, ask, merge)

  // The answer of the first backend that has what the call is about.
  const locate = <A, Miss>(ask: Ask<A, Miss | ComfyRequestError>, misses: Misses<Miss>) =>
    oneOr(
      ask,
      Effect.flatMap(findFirst(ask, misses), (found) => answerFrom(found))
    )

  // The backend with an asset's record, for a call about that asset.
  const assetHolder = (id: AssetId) =>
    Effect.flatMap(pinnedOrSole, (one) =>
      Option.isSome(one) ? Effect.succeed(one.value) : Effect.map(findAsset(id), ({ backendId }) => backendId)
    )

  const onAssetHolder = <A, E>(id: AssetId, run: Ask<A, E>) =>
    Effect.flatMap(assetHolder(id), (holder) => withGuardedBackend(holder, run))

  const byPromptIds = (
    promptIds: ReadonlyArray<PromptId>,
    run: (handle: BackendHandle, ids: ReadonlyArray<PromptId>) => Effect.Effect<void, ComfyRequestError>
  ) =>
    pinnedOr(
      (handle) => run(handle, promptIds),
      // Each backend's write invalidates the same keys: once, when all are done.
      backends.reactivity.withBatch(prompts.sendToOwners(promptIds, (handle, batch) => run(handle, batch)))
    )

  // What the one backend sends that the call names, or `merged` from all of them.
  const pinnedOrMerged = <A, E, E2>(
    open: (handle: BackendHandle) => Stream.Stream<A, E>,
    merged: Stream.Stream<A, E2>
  ) =>
    Stream.unwrap(
      Effect.gen(function* (): Effect.fn.Return<Stream.Stream<A, E | E2 | UnknownBackend>, never, RoutingContext> {
        const one = yield* pinned
        if (Option.isSome(one)) {
          return streamOf(one.value, open)
        }
        yield* nameBackends(yield* backends.ids)
        return merged
      })
    )

  const readCandidates = Effect.fnUntraced(function* (procedure: string) {
    return yield* router.route(routingRequestOf(procedure, "read", yield* RoutingContext), yield* backends.snapshots)
  })

  // `run` is given the key that the circuit of the backend had before it was leased.
  const routedRead = <A, E>(procedure: string, run: (handle: BackendHandle, key: string) => Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const one = yield* pinned
      return yield* Option.isSome(one)
        ? sendTo(procedure, one.value, run)
        : failover({
            call: { procedure },
            candidates: yield* readCandidates(procedure),
            shouldFailover: (error) => canFailoverRead(error),
            run: (id, key) => scatter.withCallBackend(id, (handle) => run(handle, key))
          })
    })

  // Claims a backend for a write: takes a slot of the first that `rank` gives
  // and that can take it, and in the same transaction records it as the owner of
  // `promptId`. A prompt that has an owner in the pool goes back to it, whatever
  // `rank` says, and never to another, unless the caller names one. One whose
  // owner left the pool is placed anew; when it can't be, that owner is kept, as
  // it may have the prompt when it joins again.
  const claim = Effect.fnUntraced(function* <E>(
    promptId: PromptId | undefined,
    rank: Rank<E>
  ): Effect.fn.Return<Claim, E | NoAvailableBackend, Scope.Scope | RoutingContext> {
    const call = yield* internals.startCall
    const first = yield* Scope.fork(yield* Effect.scope)
    const freeFirst = Scope.close(first, Exit.void)
    const claimed = (candidates: Claim["candidates"], existing = false, ownedElsewhere = false): Claim => ({
      call,
      candidates,
      takeSlot: (id) => (id === candidates[0] ? Effect.addFinalizer(() => freeFirst) : call.reserve(id)),
      freeFirst,
      existing,
      ownedElsewhere
    })
    const unowned = Scope.provide(
      call.reserveRanked((plan) => plan(rank)),
      first
    )
    if (promptId === undefined) {
      return claimed(yield* unowned)
    }
    const { backendId, existing, later } = yield* Scope.provide(
      call.reserveRanked((plan) =>
        Effect.gen(function* () {
          const ranked = yield* TxRef.make<ReadonlyArray<BackendId>>([])
          const ownerOrPlaced = directory.getOrReserve(
            promptId,
            Effect.flatMap(plan(rank), (ids) => Effect.as(TxRef.set(ranked, ids), ids[0]))
          )
          let owner = yield* ownerOrPlaced
          if (owner.existing && !(yield* backends.has(owner.backendId))) {
            yield* directory.evict(promptId, owner.backendId)
            owner = yield* ownerOrPlaced
          }
          return { ...owner, later: Array.drop(yield* TxRef.get(ranked), 1) }
        })
      ),
      first
    )
    return existing && Option.exists(yield* pinned, (id) => id !== backendId)
      ? claimed(yield* unowned, true, true)
      : claimed([backendId, ...later], existing)
  })

  // A write to the backend that the call names, or to one the router picks
  // within `limits`, which are worked out only then.
  const routedWrite = <A, E, E2 = never>(
    procedure: string,
    run: Ask<A, E>,
    limits: Effect.Effect<WriteLimits, E2> = Effect.succeed({})
  ) =>
    Effect.gen(function* () {
      const ctx = yield* RoutingContext
      if (Option.isSome(ctx.backendId)) {
        return yield* sendTo(procedure, ctx.backendId.value, run)
      }
      const {
        among = Option.none(),
        first = [],
        shouldFailover = (error: unknown) => canFailoverWrite(error)
      } = yield* limits
      const rank = (offered: ReadonlyArray<BackendSnapshot>) =>
        router.route(routingRequestOf(procedure, "write", ctx), offered)
      const { candidates, freeFirst, takeSlot } = yield* claim(undefined, (all) => {
        const offered = snapshotsAmong(all, among)
        const [leading, others] = Array.partition(offered, (snapshot) =>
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
      return yield* failover({
        call: { procedure },
        candidates,
        shouldFailover,
        run: (id) =>
          Effect.scoped(
            Effect.andThen(
              takeSlot(id),
              Effect.flatMap(leaseForCall(id), (handle) => run(handle))
            )
          ),
        onAttemptFailure: () => freeFirst
      })
    }).pipe(Effect.scoped)

  // Userdata is on one backend, unless they share it.
  const userdata = <A, E>(kind: "read" | "write", procedure: string, run: Ask<A, E>) =>
    Effect.gen(function* () {
      if (userdataBackend === "shared" || (userdataBackend === undefined && storage === "shared")) {
        const one = yield* pinnedOrSole
        return yield* Option.isSome(one)
          ? sendTo(procedure, one.value, run)
          : kind === "read"
            ? routedRead(procedure, run)
            : routedWrite(procedure, run)
      }
      return yield* sendTo(procedure, yield* oneBackend(procedure, userdataBackend), run)
    })

  // --- Prompt writes ---

  // What the files `sources` name need, from what the directory knows of
  // them, or else from what the backends say. A file no backend in the pool
  // holds is left to ComfyUI, as is every file of a request too big to read.
  // The backend that a call names loads its own, so nobody is asked then
  // unless it lacks the file (`resupply`).
  const fileNeeds = Effect.fnUntraced(function* (
    sources: FileSources
  ): Effect.fn.Return<FileNeeds, never, RoutingContext> {
    const files = storage === "local" ? filesNamedBy(sources) : Option.none()
    if (Option.isNone(files)) {
      return { copies: [], holders: Option.none(), unclear: Option.none() }
    }
    const inUse = Option.isSome(yield* pinned) ? [] : yield* scatter.idsInUse
    const located = yield* Effect.forEach(
      files.value,
      (file) =>
        Effect.option(Effect.map(holdersOf(file, isAskedFor(file) ? inUse : []), (held) => ({ file, ...held }))),
      { concurrency: COPY_CONCURRENCY }
    )
    const known = Array.getSomes(located)
    const [uploads, fixed] = Array.partition(known, (held) =>
      held.file.type === "input" ? Result.succeed(held) : Result.fail(held)
    )
    const inAll: ReadonlyArray<ReadonlyArray<BackendId>> = Array.map(fixed, ({ holders }) => holders)
    return {
      copies: Array.filter(uploads, ({ isOne }) => isOne),
      holders: Array.isReadonlyArrayNonEmpty(inAll)
        ? Option.liftPredicate(
            Array.reduce(inAll, inAll[0], (common, holders) => Array.intersection(common, holders)),
            (ids) => Array.isReadonlyArrayNonEmpty(ids)
          )
        : Option.none(),
      unclear: Array.findFirst(known, ({ isOne }) => !isOne)
    }
  })

  // The affinity key of the workflow a `RunTemplate` will run, from its
  // template described on one backend; none in a pool of one, where there is
  // nothing to choose. A backend without the template's model or uploaded
  // image cannot describe it, so the others are asked in turn. Best effort:
  // when none can, the backend that runs the template reports the problem.
  const describedAffinity = (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>, config: PoolAffinity.Config) =>
    Effect.gen(function* () {
      if ((yield* backends.ids).length < 2) {
        return Option.none<string>()
      }
      // `PoolHooks` report the caller's calls, not a read the pool makes for itself.
      const description = yield* makeFailover(scatter, Effect.succeed([])).failover({
        call: { procedure: "DescribeTemplate" },
        candidates: yield* readCandidates("DescribeTemplate"),
        shouldFailover: (error) => canFailoverRead(error) || Predicate.isTagged(error, "TemplateInvalid"),
        run: (id) =>
          scatter.withBackend(id, (handle) =>
            handle.procedures.DescribeTemplate({
              source: payload.source,
              settings: payload.settings,
              replacing: Record.keys(payload.params ?? {}),
              uploading: Record.keys(payload.uploads ?? {}),
              outputs: payload.outputs
            })
          )
      })
      return extractTemplateAffinity(config, description, payload.params ?? {})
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

  // Whether the pool knows of a prompt on one of its backends. A pool that
  // starts again learns of those from before by one read of each backend's
  // queue, whatever its health, so the first prompt with an id waits for those.
  // With one backend, the prompt goes to it either way.
  const isInPool = Effect.fnUntraced(function* (promptId: PromptId) {
    const ids = yield* backends.ids
    if (ids.length > 1) {
      yield* Effect.forEach(ids, (id) => internals.queueRead(id), { concurrency: ids.length, discard: true })
    }
    const owner = yield* directory.get(promptId)
    return Option.isSome(owner) && (yield* backends.has(owner.value.backendId))
  })

  // Places a prompt's write on the backend that its header names, or else on the
  // one with its saved template, and only then where the router says, offered
  // only the backends holding the outputs the write loads when it loads any the
  // pool knows of. Without a header, a new write that loads an `unclear` file is
  // refused: it would run with whichever picture the backend chosen has.
  const placeWrite = Effect.fnUntraced(function* (
    procedure: string,
    promptId: PromptId | undefined,
    { affinity, savedOn, workflow }: WriteHints,
    { holders, unclear }: FileNeeds
  ) {
    const ctx = yield* RoutingContext
    if (Option.isSome(ctx.backendId)) {
      const id = ctx.backendId.value
      return yield* claim(promptId, (all) => Effect.as(snapshotOf(all, id), Array.of(id)))
    }
    // A prompt id the pool already placed, on a backend still in the pool,
    // goes back there, so it needs neither the router's word nor a key.
    const isPlaced = promptId !== undefined && (yield* isInPool(promptId))
    if (!isPlaced && Option.isSome(unclear)) {
      return yield* new BackendRequired({
        procedure,
        availableBackends: unclear.value.holders,
        file: unclear.value.file
      })
    }
    if (savedOn !== undefined) {
      // The router still decides whether that backend may take a new prompt (its
      // tags, health, capabilities): no other backend has the template, so a
      // refusal fails the write.
      const request = routingRequestOf(procedure, "write", ctx, workflow)
      return yield* claim(promptId, (all) =>
        Effect.flatMap(snapshotOf(all, savedOn), (snapshot) =>
          Effect.as(router.route(request, [snapshot]), Array.of(savedOn))
        )
      )
    }
    const derived =
      !isPlaced && Option.isNone(ctx.affinityKey) && router.affinity !== undefined && affinity !== undefined
        ? yield* affinity(router.affinity)
        : Option.none<string>()
    const request = routingRequestOf(procedure, "write", ctx, workflow, Option.getOrUndefined(derived))
    // No other backend has those outputs, so the router's refusal of every
    // one that has them fails the write.
    return yield* claim(promptId, (all) => router.route(request, snapshotsAmong(all, holders)))
  })

  /**
   * Prepares the write of a prompt: everything besides sending it, which is all
   * that keeps it from running twice. Closing the scope lets go of what it holds.
   *
   * - Another call that queues the same id waits, from before the prompt is
   *   placed until a backend has it (`note`) or this call ends.
   * - It moves to the next candidate only when `canFailoverWrite` says that the
   *   failed one did not queue it.
   * - A candidate that failed before it queued the prompt is no longer its
   *   owner, unless it was before this call. After any other failure it stays
   *   the owner, so that the prompt sent again goes to where it may be.
   */
  const promptWrite = Effect.fnUntraced(function* (
    procedure: string,
    promptId: PromptId | undefined,
    hints: WriteHints
  ) {
    const openGate =
      promptId === undefined
        ? Effect.void
        : yield* internals.queueGate(
            promptId,
            Effect.map(directory.get(promptId), (owner) => Option.exists(owner, ({ uncertain }) => !uncertain))
          )
    const needs = yield* fileNeeds(hints.files ?? {})
    const { call, candidates, existing, freeFirst, ownedElsewhere, takeSlot } = yield* placeWrite(
      procedure,
      promptId,
      hints,
      needs
    )
    const isQueued = yield* Ref.make(false)
    return {
      attempts: {
        call: { procedure, promptId },
        candidates,
        pinned: Option.isSome(yield* pinned),
        shouldFailover: (error: unknown) => canFailoverWrite(error),
        onAttemptFailure: Effect.fnUntraced(function* (id: BackendId, error: unknown) {
          yield* freeFirst
          if (promptId !== undefined && !existing && !(yield* Ref.get(isQueued)) && isPreQueueFailure(error)) {
            yield* directory.release(promptId, id)
          }
        })
      },
      /** Readies a candidate to be sent the prompt: its slot, the prompt's owner, a lease, and the uploads it loads. */
      ready: Effect.fnUntraced(function* (id: BackendId) {
        yield* takeSlot(id)
        if (promptId !== undefined && id !== candidates[0]) {
          yield* directory.set(promptId, { backendId: id, uncertain: true })
        }
        const handle = yield* leaseForCall(id)
        yield* copyUploads(needs.copies, handle)
        return handle
      }),
      /**
       * Gives a candidate the uploads that its ComfyUI says it lacks, so that the
       * prompt it `refused` can be sent once more. It lost them when it was made
       * anew at the same address, which the pool can't see, or their names are
       * where the pool doesn't look. Fails with `refused` when no other has them.
       */
      resupply: Effect.fnUntraced(function* <E>(handle: BackendHandle, refused: E) {
        const lacked = storage === "local" ? Option.getOrElse(lackedBy(refused), () => []) : []
        const uploads = Array.filter(lacked, ({ type }) => type === "input")
        if (Array.isReadonlyArrayEmpty(uploads)) {
          return yield* Effect.fail(refused)
        }
        const held = yield* Effect.mapError(
          Effect.forEach(uploads, (file) => scatter.heldAnew(handle.id, file)),
          () => refused
        )
        return yield* copyUploads(held, handle)
      }),
      /** Records what a candidate says of the prompt. */
      note: Effect.fnUntraced(function* (id: BackendId, event: RunEvent) {
        yield* recordRunEvent(id, event, ownedElsewhere)
        if (RunEvent.guards.Queued(event)) {
          yield* Ref.set(isQueued, true)
          yield* call.queued(id)
          yield* openGate
        }
      })
    }
  })

  const runPrompt = <E>(
    procedure: string,
    promptId: PromptId | undefined,
    start: (handle: BackendHandle) => Stream.Stream<RunEvent, E>,
    hints: WriteHints
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const scope = yield* Scope.fork(yield* Effect.scope)
        const { attempts, note, ready, resupply } = yield* Scope.provide(promptWrite(procedure, promptId, hints), scope)
        const run = (handle: BackendHandle) =>
          start(handle).pipe(
            Stream.catch((refused) => Stream.unwrap(Effect.as(resupply(handle, refused), start(handle))))
          )
        return failoverStream({
          ...attempts,
          run: (id) =>
            Stream.unwrap(Effect.map(ready(id), (handle) => Stream.tap(run(handle), (event) => note(id, event))))
        }).pipe(Stream.onExit((exit) => Scope.close(scope, exit)))
      })
    )

  // --- Files and assets ---

  // Backends that share a disk name an upload apart themselves.
  const storeUpload = <U extends Uploading, E>(
    id: BackendId,
    uploading: U,
    upload: SendUpload<U, E>
  ): Effect.Effect<ImageRef, E> =>
    storage === "local"
      ? storeApart(id, uploading, upload)
      : Effect.tap(upload(uploading), (uploaded) => directory.recordArtifact(uploaded, id))

  // Where the original of a mask is, which fails with a 404 that names it when no backend has it.
  const holderOfOriginal = Effect.fnUntraced(function* (original: ImageRef) {
    if (original.type !== "input" || original.backend !== undefined) {
      return yield* scatter.findMaker("UploadMask", original)
    }
    const ids = yield* backends.ids
    // Those that can't say so in a moment are waited for only when no other has it.
    const { holders, isOne } = yield* holdersOf(original, ids).pipe(
      Effect.catch(() => holdersOf(original, ids, scatter.askBackend))
    )
    if (!isOne) {
      return yield* new BackendRequired({ procedure: "UploadMask", availableBackends: holders, file: original })
    }
    // Of several backends with a copy, one that takes work comes first.
    const snapshots = yield* backends.snapshots
    return Option.getOrElse(
      Array.findFirst(holders, (id) => Array.some(snapshots, (each) => each.id === id && isReadyBackend(each))),
      () => holders[0]
    )
  }, orNoOriginal)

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

  // An asset and its preview are records of one backend, so an asset made with
  // a preview is made there. A preview no backend has is left for ComfyUI to
  // refuse.
  const previewHolder = (previewId: AssetId | undefined) =>
    previewId === undefined
      ? Effect.succeedNone
      : findAsset(previewId).pipe(
          Effect.map(({ backendId }) => Option.some([backendId])),
          Effect.catchIf(
            (error) => !Predicate.isTagged(error, "NoAvailableBackend") && assetMisses.isMiss(error),
            () => Effect.succeedNone
          )
        )

  const listTemplates = fanOut(
    ({ procedures }) => procedures.ListTemplates(undefined),
    (all) => dedupeGallery(Array.flatten(all))
  )

  return forCallers<PoolError, RoutingContext>({
    // --- System & discovery ---

    GetSystemStats: () => reportedSingle("GetSystemStats", ({ procedures }) => procedures.GetSystemStats(undefined)),

    // Each server has its own flags (an upload limit, a feature one has and
    // another lacks), so a pool of several asks which backend to read.
    GetFeatures: () => reportedSingle("GetFeatures", ({ procedures }) => procedures.GetFeatures(undefined)),

    GetObjectInfo: ({ nodeClass }) =>
      Effect.gen(function* () {
        const { backendId, tags } = yield* RoutingContext
        const { id, info, key } = yield* routedRead("GetObjectInfo", (handle, circuitKey) =>
          Effect.map(handle.procedures.GetObjectInfo({ nodeClass }), (found) => ({
            id: handle.id,
            info: found,
            key: circuitKey
          }))
        )
        if (nodeClass === undefined) {
          yield* internals.reportCapabilities(id, Record.keys(info), key)
        }
        if (nodeClass === undefined || Option.isSome(backendId) || !Record.isEmptyReadonlyRecord(info)) {
          return info
        }
        // Backends differ in their node packs, and one out of use may have the class too.
        const others = Array.filter(yield* backends.snapshots, (each) => each.id !== id && hasAllTags(each.tags, tags))
        const found = yield* search(
          Array.map(others, (each) => each.id),
          (handle) =>
            Effect.map(handle.procedures.GetObjectInfo({ nodeClass }), (has) =>
              Record.isEmptyReadonlyRecord(has) ? Result.fail(has) : Result.succeed(has)
            )
        )
        return Result.isSuccess(found) ? yield* answerFrom(found.success) : info
      }),

    SearchNodes: (asked) =>
      fanOutWide(
        ({ procedures }) => procedures.SearchNodes(asked),
        ({ procedures }) => procedures.SearchNodes({ ...asked, limit: 100_000 }),
        (all) => mergeNodeSummaries(all, asked)
      ),

    // All the classes suggested are of one backend, since a prompt runs on one.
    SuggestNodes: (asked) => locate(({ procedures }) => procedures.SuggestNodes(asked), slotMisses),

    GetNodeReplacements: () =>
      fanOut(
        ({ procedures }) => procedures.GetNodeReplacements(undefined),
        (all) => mergeNodeReplacements(all)
      ),

    ListModelFolders: () =>
      fanOut(
        ({ procedures }) => procedures.ListModelFolders(undefined),
        (all) => mergeNames(all)
      ),

    ListModels: ({ folder }) =>
      fanOut(
        ({ procedures }) => procedures.ListModels({ folder }),
        (all) => mergeNames(all)
      ),

    GetModelMetadata: (model) => locate(({ procedures }) => procedures.GetModelMetadata(model), modelMisses),

    ListEmbeddings: () =>
      fanOut(
        ({ procedures }) => procedures.ListEmbeddings(undefined),
        (all) => mergeNames(all)
      ),

    ListTemplates: () => listTemplates,

    // Over the merged gallery: how well a workflow fits depends on the others.
    SearchTemplates: (asked) => Effect.map(listTemplates, (gallery) => searchTemplates(gallery, asked)),

    // --- Queue & execution ---

    QueuePrompt: (queueing) =>
      Effect.gen(function* () {
        const { attempts, note, ready, resupply } = yield* promptWrite("QueuePrompt", queueing.promptId, {
          workflow: queueing.workflow,
          files: { workflow: queueing.workflow }
        })
        return yield* failover({
          ...attempts,
          run: (id) =>
            Effect.gen(function* () {
              const handle = yield* ready(id)
              const queue = handle.procedures.QueuePrompt(queueing)
              const queued = yield* queue.pipe(
                Effect.catch((refused) => Effect.andThen(resupply(handle, refused), queue))
              )
              yield* internals.countQueued(id)
              yield* note(id, { _tag: "Queued", ...queued })
              return queued
            }).pipe(Effect.scoped)
        })
      }).pipe(Effect.scoped),

    GetQueue: () =>
      fanOut(
        (handle) => readQueue(handle),
        (all) => mergeQueues(all)
      ),

    CancelQueued: ({ promptIds }) =>
      byPromptIds(promptIds, ({ procedures }, batch) => procedures.CancelQueued({ promptIds: batch })),

    ClearQueue: () => single("ClearQueue", ({ procedures }) => procedures.ClearQueue(undefined)),

    Interrupt: (target) => {
      const { promptId } = target
      return promptId === undefined
        ? single("Interrupt", ({ procedures }) => procedures.Interrupt(target))
        : pinnedOr(
            ({ procedures }) => procedures.Interrupt(target),
            Effect.flatMap(prompts.backendOf(promptId), (owner) =>
              Option.isNone(owner)
                ? Effect.void
                : withGuardedBackend(owner.value, ({ procedures }) => procedures.Interrupt(target)).pipe(
                    Effect.catchTag("UnknownBackend", () => Effect.void)
                  )
            )
          )
    },

    FreeMemory: (payload) => single("FreeMemory", ({ procedures }) => procedures.FreeMemory(payload)),

    Run: (payload) =>
      runPrompt("Run", payload.promptId, ({ procedures }) => procedures.Run(payload), {
        workflow: payload.workflow,
        files: { workflow: payload.workflow }
      }),

    WatchPrompt: (payload) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const one = yield* pinned
          const owner = Option.isSome(one) ? one : yield* prompts.backendOf(payload.promptId)
          if (Option.isNone(owner)) {
            return yield* new PromptNotFound({ promptId: payload.promptId })
          }
          return Stream.tap(
            guardedStreamOf(owner.value, ({ procedures }) => procedures.WatchPrompt(payload)),
            (event) => recordRunEvent(owner.value, event)
          )
        })
      ),

    QueueStatus: () =>
      pinnedOrMerged(
        ({ procedures }) => procedures.QueueStatus(undefined),
        mergeQueueStatusStreams(backends, (queues) => mergeQueueMap(queues), Wire.sameQueue)
      ),

    Events: (payload) =>
      pinnedOrMerged(
        ({ procedures }) => procedures.Events(payload),
        mergeEventStreams(backends, payload, (_id, event) => event)
      ),

    // The log of several servers interleaved would cut each one's lines
    // apart (ComfyUI sends a write as it comes, not a line), so a pool of
    // several asks for the backend to follow.
    SubscribeLogs: (payload) =>
      Stream.unwrap(
        Effect.map(oneTagged("SubscribeLogs"), (id) =>
          streamOf(id, ({ procedures }) => procedures.SubscribeLogs(payload))
        )
      ),

    // --- History & jobs ---

    GetHistory: (payload) =>
      Effect.gen(function* () {
        if (payload.promptId !== undefined && Option.isNone(yield* pinned)) {
          const found = yield* prompts.historyOf(payload.promptId)
          return Option.isSome(found) ? (yield* answerFrom(found.value)).history : []
        }
        return yield* fanOut(
          (handle) => readHistory(handle, payload),
          (all) => mergeHistoryFair(all, ({ promptId }) => promptId, payload.maxItems)
        )
      }),

    ListJobs: (asked) =>
      (asked.offset ?? 0) > 0
        ? laterPage("ListJobs", (handle) => readJobs(handle, asked))
        : fanOut(
            (handle) => readJobs(handle, asked),
            (all) => mergeJobs(all, asked)
          ),

    GetJob: (asked) =>
      pinnedOr(
        (handle) => readJob(handle, asked),
        Effect.gen(function* () {
          const found = yield* prompts.askOwner(asked.promptId, (handle) =>
            readJob(handle, asked).pipe(
              Effect.asSome,
              Effect.catchTag("PromptNotFound", () => Effect.succeedNone)
            )
          )
          return Option.isSome(found) ? yield* answerFrom(found.value) : yield* new PromptNotFound(asked)
        })
      ),

    DeleteHistory: ({ promptIds }) =>
      byPromptIds(promptIds, ({ procedures }, batch) => procedures.DeleteHistory({ promptIds: batch })),

    ClearHistory: () => single("ClearHistory", ({ procedures }) => procedures.ClearHistory(undefined)),

    // --- Media & uploads ---

    GetImage: (ref) =>
      pinnedOr(
        ({ procedures }) => procedures.GetImage(ref),
        storage === "shared"
          ? routedRead("GetImage", ({ procedures }) => procedures.GetImage(ref))
          : scatter.locateImage(ref)
      ),

    GetImageStream: (ref) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const read = ({ procedures }: BackendHandle) => procedures.GetImageStream(ref)
          const one = yield* pinned
          if (Option.isSome(one)) {
            return guardedStreamOf(one.value, (handle) => read(handle))
          }
          // A backend that fails before the first chunk hands the read to
          // the next; one that breaks off later fails the stream, since its
          // bytes have reached the caller.
          return storage === "shared"
            ? failoverStream({
                call: { procedure: "GetImageStream" },
                candidates: yield* readCandidates("GetImageStream"),
                shouldFailover: (error) => canFailoverRead(error),
                run: (id) => streamOf(id, (handle) => read(handle))
              })
            : scatter.locateImageStream(ref)
        })
      ),

    // A backend that has a file of the name compares the two, and keeps
    // the name for the same bytes. When none takes work, another stores it.
    UploadImage: (uploading) =>
      routedWrite(
        "UploadImage",
        ({ id, procedures }) => storeUpload(id, uploading, (named) => procedures.UploadImage(named)),
        storage === "local" && keepsNames(uploading)
          ? Effect.map(knownHolders(requestedFile(uploading)), (first) =>
              Array.isReadonlyArrayEmpty(first)
                ? {}
                : { first, shouldFailover: (error: unknown) => canFailoverRead(error) }
            )
          : undefined
      ),

    UploadMask: (uploading) =>
      Effect.gen(function* () {
        // A pool of one has nowhere else to send it, so it checks no more
        // than a direct client does.
        const direct = yield* pinnedOrSole
        // ComfyUI answers a mask upload whose original it lacks with 200 and
        // a reference, writing nothing, so under local storage the mask goes
        // where the original is, which the backends are asked when the
        // directory has no record (a pool restarted, an image that came
        // another way). A record the backend no longer matches still sends it
        // there. The original can be a run's output, which is on the backend
        // that made it.
        const target =
          Option.isNone(direct) && storage === "local"
            ? Option.some(yield* holderOfOriginal(uploading.originalRef))
            : direct
        const store = ({ id, procedures }: BackendHandle) =>
          storeUpload(id, uploading, (named) => procedures.UploadMask(named))
        return yield* Option.isSome(target)
          ? sendTo("UploadMask", target.value, (handle) => store(handle))
          : routedWrite("UploadMask", (handle) => store(handle))
      }),

    // --- Templates & saved workflows (userdata) ---

    DescribeTemplate: (payload) => {
      const describe = ({ procedures }: BackendHandle) => procedures.DescribeTemplate(payload)
      return TemplateSource.guards.Saved(payload.source) && storage === "local"
        ? userdata("read", "DescribeTemplate", (handle) => describe(handle))
        : routedRead("DescribeTemplate", (handle) => describe(handle))
    },

    RunTemplate: (payload) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const isSaved = TemplateSource.guards.Saved(payload.source) && storage === "local"
          const isSavedOnOne = isSaved && userdataBackend !== "shared"
          const read =
            isSaved && !isSavedOnOne
              ? yield* scatter.savedWorkflow(payload.source, yield* pinned)
              : Option.none<Workflow.Workflow>()
          // It runs as it was read, so that one saved anew meanwhile loads no file that nobody was asked about.
          const source = Option.isSome(read)
            ? TemplateSource.cases.Inline.make({ workflow: read.value })
            : payload.source
          const workflow = TemplateSource.guards.Inline(source) ? source.workflow : undefined
          const start = ({ id, procedures }: BackendHandle) =>
            Stream.provideService(procedures.RunTemplate({ ...payload, source }), StoreUpload, (uploading, upload) =>
              storeUpload(id, uploading, upload)
            )
          return runPrompt("RunTemplate", payload.promptId, (handle) => start(handle), {
            savedOn: isSavedOnOne ? yield* oneBackend("RunTemplate", userdataBackend) : undefined,
            // The workflow and the params may name files uploaded earlier;
            // `uploads` go with the run to its backend, which stores them.
            files: {
              params: payload.params,
              uploads: Record.keys(payload.uploads ?? {}),
              settings: payload.settings ?? (yield* ownSettings(workflow)),
              workflow
            },
            affinity: (config) => describedAffinity({ ...payload, source }, config)
          })
        })
      ),

    ListWorkflows: () => userdata("read", "ListWorkflows", ({ procedures }) => procedures.ListWorkflows(undefined)),

    GetWorkflow: (payload) => userdata("read", "GetWorkflow", ({ procedures }) => procedures.GetWorkflow(payload)),

    SaveWorkflow: (payload) => userdata("write", "SaveWorkflow", ({ procedures }) => procedures.SaveWorkflow(payload)),

    MoveWorkflow: (payload) => userdata("write", "MoveWorkflow", ({ procedures }) => procedures.MoveWorkflow(payload)),

    DeleteWorkflow: (payload) =>
      userdata("write", "DeleteWorkflow", ({ procedures }) => procedures.DeleteWorkflow(payload)),

    // --- Assets ---
    //
    // Each backend has a database of its own, whatever the pool's storage.

    // A cursor is of one backend's listing.
    ListAssets: (asked) =>
      asked.after !== undefined || (asked.offset ?? 0) > 0
        ? laterPage("ListAssets", ({ procedures }) => procedures.ListAssets(asked))
        : fanOut(
            ({ procedures }) => procedures.ListAssets(asked),
            (all) => mergeAssets(all, asked)
          ),

    GetAsset: ({ id }) => locate(({ procedures }) => procedures.GetAsset({ id }), assetMisses),

    GetAssetContent: ({ id }) => onAssetHolder(id, ({ procedures }) => procedures.GetAssetContent({ id })),

    GetAssetContentStream: ({ id }) =>
      Stream.unwrap(
        Effect.map(assetHolder(id), (holder) =>
          guardedStreamOf(holder, ({ procedures }) => procedures.GetAssetContentStream({ id }))
        )
      ),

    HasAssetHash: ({ hash }) =>
      oneOr(({ procedures }) => procedures.HasAssetHash({ hash }), scatter.hasAssetHash(hash)),

    UploadAsset: (payload) =>
      routedWrite(
        "UploadAsset",
        ({ id, procedures }) => recordAsset(id, procedures.UploadAsset(payload)),
        Effect.gen(function* () {
          return (yield* backends.ids).length > 1 ? { among: yield* previewHolder(payload.previewId) } : {}
        })
      ),

    // The bytes are on the backends that say they have the hash, so the asset
    // is made on one of those.
    CreateAssetFromHash: (payload) =>
      routedWrite(
        "CreateAssetFromHash",
        ({ id, procedures }) => recordAsset(id, procedures.CreateAssetFromHash(payload)),
        Effect.gen(function* () {
          if ((yield* backends.ids).length <= 1) {
            return {}
          }
          const having = yield* scatter.findHashHolders(payload.hash)
          const withPreview = Option.filter(
            Option.map(yield* previewHolder(payload.previewId), (previewIds) => Array.intersection(having, previewIds)),
            (matched) => Array.isReadonlyArrayNonEmpty(matched)
          )
          return {
            among: Option.orElse(withPreview, () => Option.some(having)),
            shouldFailover: (error: unknown) =>
              canFailoverWrite(error) || Predicate.isTagged(error, "AssetBlobNotFound")
          }
        })
      ),

    UpdateAsset: (payload) => onAssetHolder(payload.id, ({ procedures }) => procedures.UpdateAsset(payload)),

    DeleteAsset: (payload) => onAssetHolder(payload.id, ({ procedures }) => procedures.DeleteAsset(payload)),

    ListAssetTags: (asked) =>
      fanOutWide(
        ({ procedures }) => procedures.ListAssetTags(asked),
        (handle) => allTags(handle, asked),
        (all) => mergeAssetTags(all, asked)
      ),

    // A tag that is just outside `limit` on each backend can be within it for
    // the pool, so each is asked for all that ComfyUI gives at once.
    RefineAssetTags: (asked) =>
      fanOutWide(
        ({ procedures }) => procedures.RefineAssetTags(asked),
        ({ procedures }) => procedures.RefineAssetTags({ ...asked, limit: maxTagsPage }),
        (all) => mergeRefinedAssetTags(all, asked)
      ),

    AddAssetTags: (payload) => onAssetHolder(payload.id, ({ procedures }) => procedures.AddAssetTags(payload)),

    RemoveAssetTags: (payload) => onAssetHolder(payload.id, ({ procedures }) => procedures.RemoveAssetTags(payload))
  })
}

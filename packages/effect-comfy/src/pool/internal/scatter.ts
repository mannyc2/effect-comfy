/**
 * Bounded-concurrency fan-out and scatter-probe helpers for `MultiHost` and
 * `ClusterRpcs`.
 */
import { Array, Effect, Match, Number, Option, Order, Ref, Result, Schema, Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Rpc } from "effect/rpc"
import {
  AssetBlobNotFound,
  type AssetNotFound,
  AssetRefused,
  AssetsDisabled,
  ComfyRequestError,
  type ModelMetadataNotFound,
  type NodeSlotNotFound
} from "../../ComfyError.ts"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import {
  type Asset,
  type AssetHash,
  type AssetId,
  filesOf,
  type HistoryEntry,
  type ImageRef,
  type ModelMetadata
} from "../../ComfySchema.ts"
import type { ImageRequest } from "../../internal/files.ts"
import { isNotFound } from "../../internal/http.ts"
import type * as NodeSuggestions from "../../workflow/NodeSuggestions.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, UnknownBackend } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import {
  circuitErrorToNoAvailableBackend,
  executeWithCircuit,
  executeWithCircuitMapped,
  guardStreamOpenMapped,
  isCircuitBreakerError,
  openStream
} from "./circuit.ts"
import { internalsOf } from "./backendInternals.ts"

/** Maximum number of backends probed or fanned out to concurrently. */
export const SCATTER_CONCURRENCY = 8

type BackendsService = ComfyBackends["Service"]
type DirectoryService = PromptDirectory["Service"]
type MaybeBreaker = Option.Option<CircuitBreaker.CircuitBreaker>

const isUnknownBackend = Schema.is(UnknownBackend)

/** Typed error returned by per-backend circuit-guarded probes. */
export type ProbeError = ComfyRequestError | CircuitBreaker.CircuitBreakerError

/** Runs `f` with a scoped lease on `id`. */
export const withBackend = <A, E, R>(
  backends: BackendsService,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
) => Effect.scoped(Effect.flatMap(backends.get(id), (handle) => f(handle)))

/**
 * Says on the span of the current call which backends do its work: the last
 * ones named stay, so a call that fails over ends up with the backend it ended
 * on. Only for the call itself. What the pool reads for its own sake (which
 * backend has a prompt, an upload to copy) names none.
 */
export const nameBackends = (ids: ReadonlyArray<BackendId>): Effect.Effect<void> =>
  Array.match(ids, {
    onEmpty: () => Effect.void,
    onNonEmpty: (named) =>
      Effect.annotateCurrentSpan(named.length === 1 ? { "comfy.backend": named[0] } : { "comfy.backends": named })
  })

/** A scoped lease on `id` to do the work of a call, whose span then names it. */
export const leaseForCall = (backends: BackendsService, id: BackendId) =>
  Effect.tap(backends.get(id), () => nameBackends([id]))

/** Runs a call, or one attempt at it, with a scoped lease on `id` (`leaseForCall`). */
export const withCallBackend = <A, E, R>(
  backends: BackendsService,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
) => Effect.scoped(Effect.flatMap(leaseForCall(backends, id), (handle) => f(handle)))

// `backends.get(id)` runs *inside* `executeWithCircuitMapped`, so an
// already-open circuit fails fast without building a fresh `LayerMap` entry.
const guarded = <A, E, R>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  leased: Effect.Effect<A, E, R>
) => Effect.flatMap(internalsOf(backends).circuitKeyFor(id), (key) => executeWithCircuitMapped(breaker, key, leased))

/**
 * Runs a call with a scoped lease on `id` (`leaseForCall`), guarded by
 * `breaker` (when present) and mapping any `CircuitBreakerError` into
 * `NoAvailableBackend`.
 */
export const withGuardedBackend = <A, E, R>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend, R> =>
  guarded(backends, breaker, id, withCallBackend(backends, id, f))

/** `withGuardedBackend` for a read the pool makes for a call, which its span names no backend for. */
export const withGuardedRead = <A, E, R>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend, R> =>
  guarded(backends, breaker, id, withBackend(backends, id, f))

/**
 * Runs a single backend read through `breaker` using `internalsOf(backends).circuitKeyFor(id)`,
 * collapsing `UnknownBackend` to `Option.none()` while keeping the read's own
 * errors and `CircuitBreakerError` in the error channel.
 */
export const withCircuitBackend = <A, E>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  f: (handle: BackendHandle) => Effect.Effect<A, E>
): Effect.Effect<Option.Option<A>, E | CircuitBreaker.CircuitBreakerError> =>
  Effect.flatMap(internalsOf(backends).circuitKeyFor(id), (key) =>
    executeWithCircuit(breaker, key, withBackend(backends, id, f))
  ).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => isUnknownBackend(error),
      () => Effect.succeedNone
    )
  )

const isComfyRequestError = Schema.is(ComfyRequestError)
const isAssetRefused = Schema.is(AssetRefused)
const isAssetsDisabled = Schema.is(AssetsDisabled)

const toScatterFailure = <E>(error: E | CircuitBreaker.CircuitBreakerError): E | NoAvailableBackend =>
  isCircuitBreakerError(error) ? circuitErrorToNoAvailableBackend(error) : error

// Of the reasons no backend answered: a non-404 request failure, then an open
// circuit (which both may pass), then a concrete refusal (`AssetRefused`),
// then `AssetsDisabled`, then anything else (such as a 404 from an older server).
export const firstScatterFailure = <E>(
  errors: Array.NonEmptyReadonlyArray<E | CircuitBreaker.CircuitBreakerError>
): E | NoAvailableBackend =>
  toScatterFailure(
    Option.getOrElse(
      Array.findFirst(errors, (error) => isComfyRequestError(error) && !isNotFound(error)).pipe(
        Option.orElse(() => Array.findFirst(errors, (error) => isCircuitBreakerError(error))),
        Option.orElse(() => Array.findFirst(errors, (error) => isAssetRefused(error))),
        Option.orElse(() => Array.findFirst(errors, (error) => isAssetsDisabled(error)))
      ),
      () => errors[0]
    )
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

// The backends that have a file at `ref`: each is asked for its first bytes.
// One that cannot answer may have one too; it is left out when another does, so
// that a backend out of use does not take every file with it, and nothing is
// recorded then, so that the next read asks it again.
const askWhoHolds = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRef,
  breaker: MaybeBreaker
): Effect.fn.Return<Array.NonEmptyReadonlyArray<BackendId>, ComfyRequestError | NoAvailableBackend> {
  const probes = yield* Effect.forEach(
    yield* backends.ids,
    (id) =>
      withCircuitBackend(backends, breaker, id, (handle) =>
        Effect.as(Stream.runHead(handle.procedures.GetImageStream(ref)), id)
      ).pipe(Effect.result),
    { concurrency: SCATTER_CONCURRENCY }
  )
  const [answers, errors] = Array.separate(probes)
  const holders = Array.getSomes(answers)
  if (Array.isReadonlyArrayNonEmpty(holders)) {
    if (Array.every(errors, (error) => !isCircuitBreakerError(error) && isNotFound(error))) {
      yield* Effect.forEach(holders, (id) => directory.recordArtifact(ref, id), { discard: true })
    }
    return holders
  }
  return yield* Array.isReadonlyArrayNonEmpty(errors)
    ? firstScatterFailure(errors)
    : new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/**
 * The backend whose output or temp file `ref` is, under `storage: "local"`:
 * the one it names (`ImageRef.backend`), the one the directory saw make it, or
 * without either, the only one that has it. Each backend numbers its own
 * outputs, so when several made a file of that name and `ref` says no more,
 * this fails with `BackendRequired` rather than give one of them.
 */
export const findMaker = Effect.fnUntraced(function* (
  backends: BackendsService,
  directory: DirectoryService,
  procedure: string,
  { backend, filename, subfolder, type }: ImageRef,
  breaker: MaybeBreaker
): Effect.fn.Return<BackendId, ComfyRequestError | UnknownBackend | NoAvailableBackend | BackendRequired> {
  if (backend !== undefined) {
    return yield* Array.findFirst(yield* backends.ids, (id) => id === backend).pipe(
      Effect.fromOption,
      Effect.mapError(() => new UnknownBackend({ backendId: backend }))
    )
  }
  const ids = yield* backends.ids
  if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
    return ids[0]
  }
  const file: ImageRef = { filename, subfolder, type }
  const known = yield* Effect.filter(yield* directory.locateArtifact(file), (id) => backends.has(id))
  const holders = Array.isReadonlyArrayNonEmpty(known) ? known : yield* askWhoHolds(backends, directory, file, breaker)
  return holders.length === 1 ? holders[0] : yield* new BackendRequired({ procedure, availableBackends: holders, file })
})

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

/** Streams `ref` from `id`, whose circuit guards the read up to its first chunk. */
export const streamFromBackend = (
  backends: BackendsService,
  breaker: MaybeBreaker,
  id: BackendId,
  ref: ImageRequest
): Stream.Stream<Uint8Array, ComfyRequestError | UnknownBackend | NoAvailableBackend> =>
  Stream.unwrap(
    Effect.map(internalsOf(backends).circuitKeyFor(id), (key) =>
      guardStreamOpenMapped(
        breaker,
        key,
        Stream.unwrap(Effect.map(leaseForCall(backends, id), (handle) => handle.procedures.GetImageStream(ref)))
      )
    )
  )

/**
 * Finds a backend holding the upload `ref` in `storage: "local"` mode, and
 * downloads it: tries the backends `PromptDirectory` records as holding it first, in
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
 * Streams the upload `ref` in `storage: "local"` mode from a backend that holds
 * it, found as `findImage` finds it. Each backend asked is pulled up to its first
 * chunk (`openStream`), so one without the file answers its 404 before a
 * byte reaches the caller. The first to answer with the file is read; any
 * other that answers with it too has its request closed at once rather than
 * held while the winner is read.
 */
const streamUpload = (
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
        Effect.flatMap(internalsOf(backends).circuitKeyFor(id), (key) =>
          executeWithCircuit(breaker, key, openAndClaim(id))
        ).pipe(Effect.catchTag("UnknownBackend", () => Effect.succeedNone))
      const { backendId, value } = yield* findHolder(backends, directory, ref, (id) => probe(id))
      yield* nameBackends([backendId])
      return value
    })
  )

// How much a `ModelMetadataNotFound` found, most first: the file without
// metadata, then the folder without the file.
const foundRank: Readonly<Record<ModelMetadataNotFound["missing"], number>> = { metadata: 0, file: 1, folder: 2 }

/** What a backend that was asked for it has. */
export interface Found<A> {
  readonly backendId: BackendId
  readonly value: A
}

/**
 * Asks the backends `ids`, at most `SCATTER_CONCURRENCY` at a time, up to the
 * first that has what `ask` looks for; `ask` succeeds with why a backend has
 * it not, and those misses are the answer when none has it. One that does not
 * answer may have it, so unless another does, this fails with its request
 * error or open circuit.
 */
export const search = Effect.fnUntraced(function* <A, Miss>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  ids: ReadonlyArray<BackendId>,
  ask: (handle: BackendHandle) => Effect.Effect<Result.Result<A, Miss>, ComfyRequestError>
): Effect.fn.Return<Result.Result<Found<A>, ReadonlyArray<Miss>>, ComfyRequestError | NoAvailableBackend> {
  const probes = yield* Stream.fromIterable(ids).pipe(
    Stream.mapEffect(
      (id) =>
        withCircuitBackend(backends, breaker, id, (handle) =>
          Effect.map(ask(handle), (answer) => Result.map(answer, (value) => ({ backendId: id, value })))
        ).pipe(Effect.result),
      { concurrency: SCATTER_CONCURRENCY, unordered: true }
    ),
    Stream.takeUntil(
      (probe) => Result.isSuccess(probe) && Option.exists(probe.success, (answer) => Result.isSuccess(answer))
    ),
    Stream.runCollect
  )
  const [answered, errors] = Array.separate(probes)
  const [found, misses] = Array.separate(Array.getSomes(answered))
  if (Array.isReadonlyArrayNonEmpty(found)) {
    return Result.succeed(found[0])
  }
  return Array.isReadonlyArrayNonEmpty(errors) ? yield* firstScatterFailure(errors) : Result.fail(misses)
})

// `search` over the whole pool, which fails with the first of the misses by
// `missOrder` when no backend has it.
const findFirst = Effect.fnUntraced(function* <A, Miss>(
  backends: BackendsService,
  breaker: MaybeBreaker,
  ask: (handle: BackendHandle) => Effect.Effect<Result.Result<A, Miss>, ComfyRequestError>,
  missOrder: Order.Order<Miss>
): Effect.fn.Return<Found<A>, Miss | ComfyRequestError | NoAvailableBackend> {
  const found = yield* search(backends, breaker, yield* backends.ids, (handle) => ask(handle))
  if (Result.isSuccess(found)) {
    return found.success
  }
  const misses = found.failure
  return yield* Array.isReadonlyArrayNonEmpty(misses)
    ? Effect.fail(Array.min(misses, missOrder))
    : new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/**
 * Reads a model file's metadata from a backend that has the file. Each
 * backend keeps models of its own, whatever the pool's storage, so this asks
 * them all. When none answers with metadata, it fails with the
 * `ModelMetadataNotFound` that found the most.
 */
export const findModelMetadata = (
  backends: BackendsService,
  model: { readonly folder: string; readonly filename: string },
  breaker: MaybeBreaker
): Effect.Effect<ModelMetadata, ModelMetadataNotFound | ComfyRequestError | NoAvailableBackend> =>
  Effect.flatMap(
    findFirst(
      backends,
      breaker,
      (handle) =>
        handle.procedures.GetModelMetadata(model).pipe(
          Effect.map((metadata) => Result.succeed(metadata)),
          Effect.catchTag("ModelMetadataNotFound", (notFound) => Effect.succeed(Result.fail(notFound)))
        ),
      Order.mapInput(Number.Order, (error: ModelMetadataNotFound) => foundRank[error.missing])
    ),
    ({ backendId, value }) => Effect.as(nameBackends([backendId]), value)
  )

// How much a `NodeSlotNotFound` found, most first: the class without the input
// or output, then classes with names like the one asked for.
const nearestSlot: Order.Order<NodeSlotNotFound> = Order.combine(
  Order.mapInput(Order.Boolean, ({ missing }) => missing === "class"),
  Order.mapInput(Order.Boolean, ({ choices }) => Array.isReadonlyArrayEmpty(choices))
)

/**
 * Suggests what to link to a node, from a backend that has its class. All the
 * classes suggested are of that one backend, since a prompt runs on one. When
 * no backend has what was asked for, it fails with the `NodeSlotNotFound` that
 * found the most.
 */
export const findSuggestions = (
  backends: BackendsService,
  asked: Rpc.Payload<typeof ComfyRpcs.SuggestNodes>,
  breaker: MaybeBreaker
): Effect.Effect<NodeSuggestions.Suggestions, NodeSlotNotFound | ComfyRequestError | NoAvailableBackend> =>
  Effect.flatMap(
    findFirst(
      backends,
      breaker,
      (handle) =>
        handle.procedures.SuggestNodes(asked).pipe(
          Effect.map((suggestions) => Result.succeed(suggestions)),
          Effect.catchTag("NodeSlotNotFound", (notFound) => Effect.succeed(Result.fail(notFound)))
        ),
      nearestSlot
    ),
    ({ backendId, value }) => Effect.as(nameBackends([backendId]), value)
  )

type AssetMiss = AssetNotFound | AssetRefused | AssetsDisabled | ComfyRequestError

// How much an answer says about an asset, most first. The request error is the
// 404 of a ComfyUI older than its Assets API.
const missRank = (miss: AssetMiss): number =>
  Match.valueTags(miss, {
    AssetRefused: () => 0,
    AssetNotFound: () => 1,
    AssetsDisabled: () => 2,
    ComfyRequestError: () => 3
  })

/**
 * Finds the backend with an asset's record, and the record. Each backend has
 * a database of its own, whatever the pool's storage, so this asks them all;
 * one without the Assets API has no asset.
 */
export const findAsset = (
  backends: BackendsService,
  id: AssetId,
  breaker: MaybeBreaker
): Effect.Effect<{ readonly backendId: BackendId; readonly value: Asset }, AssetMiss | NoAvailableBackend> =>
  findFirst(
    backends,
    breaker,
    (handle) =>
      handle.procedures.GetAsset({ id }).pipe(
        Effect.map((asset) => Result.succeed(asset)),
        Effect.catchTag(["AssetNotFound", "AssetRefused", "AssetsDisabled"], (miss) =>
          Effect.succeed(Result.fail<AssetMiss>(miss))
        ),
        Effect.catchTag("ComfyRequestError", (error) =>
          isNotFound(error) ? Effect.succeed(Result.fail<AssetMiss>(error)) : Effect.fail(error)
        )
      ),
    Order.mapInput(Number.Order, (miss: AssetMiss) => missRank(miss))
  )

// The backends that say they hold `hash`, or none when every backend that has
// the Assets API says it does not. One that could not answer may hold it, so
// unless another does, its failure is the answer. `enough` stops the search.
const askForHash = Effect.fnUntraced(function* (
  backends: BackendsService,
  hash: AssetHash,
  breaker: MaybeBreaker,
  enough: (holds: boolean) => boolean
): Effect.fn.Return<ReadonlyArray<BackendId>, AssetsDisabled | AssetRefused | ComfyRequestError | NoAvailableBackend> {
  const probes = yield* Stream.fromIterable(yield* backends.ids).pipe(
    Stream.mapEffect(
      (id) =>
        withCircuitBackend(backends, breaker, id, (handle) =>
          Effect.map(handle.procedures.HasAssetHash({ hash }), (holds) => ({ id, holds }))
        ).pipe(Effect.result),
      { concurrency: SCATTER_CONCURRENCY, unordered: true }
    ),
    Stream.takeUntil((probe) => Result.isSuccess(probe) && Option.exists(probe.success, ({ holds }) => enough(holds))),
    Stream.runCollect
  )
  const [found, errors] = Array.separate(probes)
  const answers = Array.getSomes(found)
  const holders = Array.filter(answers, ({ holds }) => holds)
  if (Array.isReadonlyArrayNonEmpty(holders)) {
    return Array.map(holders, ({ id }) => id)
  }
  // A backend whose Assets API is off holds no asset.
  const unsure = Array.filter(errors, (error) => !isAssetsDisabled(error))
  if (Array.isReadonlyArrayNonEmpty(unsure)) {
    return yield* firstScatterFailure(unsure)
  }
  if (Array.isReadonlyArrayNonEmpty(answers)) {
    return []
  }
  return yield* Array.isReadonlyArrayNonEmpty(errors)
    ? firstScatterFailure(errors)
    : new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/** Whether a backend of the pool holds the bytes of `hash`, asking up to the first that does. */
export const hasAssetHash = (
  backends: BackendsService,
  hash: AssetHash,
  breaker: MaybeBreaker
): Effect.Effect<boolean, AssetsDisabled | AssetRefused | ComfyRequestError | NoAvailableBackend> =>
  Effect.flatMap(
    askForHash(backends, hash, breaker, (holds) => holds),
    (holders) => Effect.as(nameBackends(holders), Array.isReadonlyArrayNonEmpty(holders))
  )

/** Every backend that holds the bytes of `hash`; `AssetBlobNotFound` when none does. */
export const findHashHolders = (
  backends: BackendsService,
  hash: AssetHash,
  breaker: MaybeBreaker
): Effect.Effect<
  Array.NonEmptyReadonlyArray<BackendId>,
  AssetBlobNotFound | AssetsDisabled | AssetRefused | ComfyRequestError | NoAvailableBackend
> =>
  Effect.filterOrFail(
    askForHash(backends, hash, breaker, () => false),
    (holders) => Array.isReadonlyArrayNonEmpty(holders),
    () => new AssetBlobNotFound({ hash })
  )

// Whether any backend with a file at `ref` has the file meant: an upload that
// names no backend, which the pool copies under its name.
const isOnAnyHolder = (ref: ImageRef): boolean => ref.type === "input" && ref.backend === undefined

/**
 * Downloads `ref` in `storage: "local"` mode: an upload from whichever backend
 * holds it (`findImage`), an output from the one that made it (`findMaker`).
 */
export const locateImage = (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRequest,
  breaker: MaybeBreaker
): Effect.Effect<Uint8Array, ComfyRequestError | UnknownBackend | NoAvailableBackend | BackendRequired> =>
  isOnAnyHolder(ref)
    ? Effect.flatMap(findImage(backends, directory, ref, breaker), ({ backendId, bytes }) =>
        Effect.as(nameBackends([backendId]), bytes)
      )
    : Effect.flatMap(findMaker(backends, directory, "GetImage", ref, breaker), (id) =>
        withGuardedBackend(backends, breaker, id, (handle) => handle.procedures.GetImage(ref))
      )

/** `locateImage`, streaming the file as `GetImageStream` does. */
export const locateImageStream = (
  backends: BackendsService,
  directory: DirectoryService,
  ref: ImageRequest,
  breaker: MaybeBreaker
): Stream.Stream<Uint8Array, ComfyRequestError | UnknownBackend | NoAvailableBackend | BackendRequired> =>
  isOnAnyHolder(ref)
    ? streamUpload(backends, directory, ref, breaker)
    : Stream.unwrap(
        Effect.map(findMaker(backends, directory, "GetImageStream", ref, breaker), (id) =>
          streamFromBackend(backends, breaker, id, ref)
        )
      )

/**
 * Fans out a read across all registered backends with bounded concurrency.
 * Succeeds if at least one backend answers; fails with the first
 * `ComfyRequestError`, `NoAvailableBackend` or other error of the read when
 * every backend fails or has an open circuit. Names no backend on the call's
 * span: for a call that looks for the one that has something.
 */
export const askAll = Effect.fnUntraced(function* <A, E>(
  backends: BackendsService,
  run: (handle: BackendHandle) => Effect.Effect<A, E>,
  breaker: MaybeBreaker
): Effect.fn.Return<ReadonlyArray<{ readonly id: BackendId; readonly value: A }>, E | NoAvailableBackend> {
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
    return yield* Effect.fail(firstScatterFailure(errors))
  }
  return yield* new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })
})

/** `askAll` for a call that merges the answers, whose span names the backends that gave one. */
export const fanOutRead = <A, E>(
  backends: BackendsService,
  run: (handle: BackendHandle) => Effect.Effect<A, E>,
  breaker: MaybeBreaker
) => Effect.tap(askAll(backends, run, breaker), (answers) => nameBackends(Array.map(answers, ({ id }) => id)))

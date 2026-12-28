/**
 * Calls to the backends of a pool: to one, through its circuit, and to several
 * at once, for `MultiHost`, `ClusterRpcs` and the pooled procedures.
 */
import { Array, Effect, Match, Option, Order, Ref, Result, Schema, Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import {
  AssetBlobNotFound,
  type AssetNotFound,
  AssetRefused,
  AssetsDisabled,
  ComfyRequestError,
  ModelMetadataNotFound,
  NodeSlotNotFound
} from "../../ComfyError.ts"
import { type AssetHash, type AssetId, filesOf, type HistoryEntry, type ImageRef } from "../../ComfySchema.ts"
import type { ImageRequest } from "../../internal/files.ts"
import * as ComfyHttp from "../../internal/http.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, UnknownBackend } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { executeWithCircuit, isCircuitBreakerError, openStream, withoutCircuitError } from "./circuit.ts"
import { internalsOf } from "./backendInternals.ts"

/** Maximum number of backends probed or fanned out to concurrently. */
export const SCATTER_CONCURRENCY = 8

type DirectoryService = PromptDirectory["Service"]

const isUnknownBackend = Schema.is(UnknownBackend)
const isComfyRequestError = Schema.is(ComfyRequestError)
const isAssetRefused = Schema.is(AssetRefused)
const isAssetsDisabled = Schema.is(AssetsDisabled)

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

/** What a backend that was asked for it has. */
export interface Found<A> {
  readonly backendId: BackendId
  readonly value: A
}

/** What was found, as the answer of a call, whose span then names the backend that has it. */
export const answerFrom = <A>({ backendId, value }: Found<A>): Effect.Effect<A> =>
  Effect.as(nameBackends([backendId]), value)

/** Why a pool without backends answers nothing. */
export const emptyPool = () => new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })

/**
 * How a call fails that no backend answered, with the `errors` of all that were
 * asked: with a request failure other than a 404, then an open circuit (which
 * both may pass), then a concrete refusal (`AssetRefused`), then
 * `AssetsDisabled`, then anything else (such as a 404 from an older server).
 */
export const failWith = <E>(
  errors: ReadonlyArray<E | CircuitBreaker.CircuitBreakerError>
): Effect.Effect<never, E | NoAvailableBackend> =>
  Array.match(errors, {
    onEmpty: () => Effect.fail(emptyPool()),
    onNonEmpty: (failed) =>
      Effect.fail(
        withoutCircuitError(
          Array.findFirst(failed, (error) => isComfyRequestError(error) && !ComfyHttp.isNotFound(error)).pipe(
            Option.orElse(() => Array.findFirst(failed, (error) => isCircuitBreakerError(error))),
            Option.orElse(() => Array.findFirst(failed, (error) => isAssetRefused(error))),
            Option.orElse(() => Array.findFirst(failed, (error) => isAssetsDisabled(error))),
            Option.getOrElse(() => failed[0])
          )
        )
      )
  })

/**
 * Asks `items`, one for each backend, at most `concurrency` at a time, so that
 * one that is slow holds up no other, and gives the answers and the errors in the
 * order of `items`. With `enough`, it stops at the first answer that is: they are
 * in the order they came, and the backends not done by then are interrupted.
 * `ask` gives `None` for a backend that has left the pool.
 */
export const scatter = <Item, A, E>(
  items: ReadonlyArray<Item>,
  ask: (item: Item) => Effect.Effect<Option.Option<A>, E>,
  {
    concurrency = SCATTER_CONCURRENCY,
    enough
  }: { readonly concurrency?: number; readonly enough?: (answer: A) => boolean } = {}
): Effect.Effect<readonly [answers: ReadonlyArray<A>, errors: ReadonlyArray<E>]> =>
  Effect.map(
    enough === undefined
      ? Effect.forEach(items, (item) => Effect.result(ask(item)), { concurrency })
      : Stream.fromIterable(items).pipe(
          Stream.mapEffect((item) => Effect.result(ask(item)), { concurrency, unordered: true }),
          Stream.takeUntil(
            (asked) => Result.isSuccess(asked) && Option.exists(asked.success, (answer) => enough(answer))
          ),
          Stream.runCollect
        ),
    (asked) => {
      const [answered, errors] = Array.separate(asked)
      return [Array.getSomes(answered), errors]
    }
  )

/** Records that `backendId` has every file of `outputs`. */
export const recordFiles = (
  directory: DirectoryService,
  backendId: BackendId,
  outputs: HistoryEntry["outputs"]
): Effect.Effect<void> =>
  Effect.forEach(filesOf(outputs), (ref) => directory.recordArtifact(ref, backendId), { discard: true })

/** Records that `backendId` has every file that the prompts of `entries` made. */
export const recordOutputs = (
  directory: DirectoryService,
  backendId: BackendId,
  entries: ReadonlyArray<Pick<HistoryEntry, "outputs">>
): Effect.Effect<void> =>
  Effect.forEach(entries, ({ outputs }) => recordFiles(directory, backendId, outputs), { discard: true })

/** How a backend says that it has not what is looked for, and which of them says the most, first. */
export interface Misses<Miss> {
  readonly isMiss: (error: Miss | ComfyRequestError) => error is Miss
  readonly order: Order.Order<Miss>
}

/** Of a model's metadata: the file without metadata, then the folder without the file. */
export const modelMisses: Misses<ModelMetadataNotFound> = {
  isMiss: Schema.is(ModelMetadataNotFound),
  order: Order.mapInput(Order.Number, ({ missing }) => ({ metadata: 0, file: 1, folder: 2 })[missing])
}

/** Of what to link: the class without the input or output, then classes with names like the one asked for. */
export const slotMisses: Misses<NodeSlotNotFound> = {
  isMiss: Schema.is(NodeSlotNotFound),
  order: Order.combine(
    Order.mapInput(Order.Boolean, ({ missing }) => missing === "class"),
    Order.mapInput(Order.Boolean, ({ choices }) => Array.isReadonlyArrayEmpty(choices))
  )
}

type AssetMiss = AssetNotFound | AssetRefused | AssetsDisabled | ComfyRequestError

/**
 * Of an asset, however ComfyUI says that there is none. The request error is the
 * 404 of a ComfyUI older than its Assets API.
 */
export const assetMisses: Misses<AssetMiss> = {
  isMiss: (error): error is AssetMiss => !isComfyRequestError(error) || ComfyHttp.isNotFound(error),
  order: Order.mapInput(Order.Number, (miss) =>
    Match.valueTags(miss, {
      AssetRefused: () => 0,
      AssetNotFound: () => 1,
      AssetsDisabled: () => 2,
      ComfyRequestError: () => 3
    })
  )
}

// One answer among those of several backends: `None` from one that left the pool.
const answerOf = <A, E>(
  id: BackendId,
  asked: Effect.Effect<A, E | UnknownBackend>
): Effect.Effect<Option.Option<Found<A>>, E> =>
  asked.pipe(
    Effect.map((value) => Option.some<Found<A>>({ backendId: id, value })),
    Effect.catchIf(
      (error) => isUnknownBackend(error),
      () => Effect.succeedNone
    )
  )

// Whether any backend with a file at `ref` has the file meant: an upload that
// names no backend, which the pool copies under its name.
const isOnAnyHolder = (ref: ImageRef): boolean => ref.type === "input" && ref.backend === undefined

/** The calls to the backends of one pool, which its clients share. */
export type Scatter = ReturnType<typeof makeScatter>

export const makeScatter = (
  backends: ComfyBackends["Service"],
  directory: DirectoryService,
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>
) => {
  /** Runs `use` of the backend `id` through its circuit, by the circuit's key as it is before. */
  const throughCircuit = <A, E>(id: BackendId, use: (key: string) => Effect.Effect<A, E>) =>
    Effect.flatMap(internalsOf(backends).circuitKeyFor(id), (key) => executeWithCircuit(breaker, key, use(key)))

  /** Runs `use` with a scoped lease on `id`. */
  const withBackend = <A, E>(id: BackendId, use: (handle: BackendHandle) => Effect.Effect<A, E>) =>
    Effect.scoped(Effect.flatMap(backends.get(id), (handle) => use(handle)))

  /** A scoped lease on `id` to do the work of a call, whose span then names it. */
  const leaseForCall = (id: BackendId) => Effect.tap(backends.get(id), () => nameBackends([id]))

  /** Runs a call, or one attempt at it, with a scoped lease on `id` (`leaseForCall`). */
  const withCallBackend = <A, E>(id: BackendId, use: (handle: BackendHandle) => Effect.Effect<A, E>) =>
    Effect.scoped(Effect.flatMap(leaseForCall(id), (handle) => use(handle)))

  /**
   * `withCallBackend` through the circuit of `id`: one that is open fails with
   * `NoAvailableBackend`, before the backend is leased.
   */
  const withGuardedBackend = <A, E>(
    id: BackendId,
    use: (handle: BackendHandle, key: string) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend> =>
    Effect.mapError(
      throughCircuit(id, (key) => withCallBackend(id, (handle) => use(handle, key))),
      (error) => withoutCircuitError(error)
    )

  /** `withGuardedBackend` for a read the pool makes for a call, which its span names no backend for. */
  const withGuardedRead = <A, E>(
    id: BackendId,
    use: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.Effect<A, E | UnknownBackend | NoAvailableBackend> =>
    Effect.mapError(
      throughCircuit(id, () => withBackend(id, use)),
      (error) => withoutCircuitError(error)
    )

  /** The stream of a call from `id`, on a lease that lasts as long as it does. */
  const streamOf = <A, E>(id: BackendId, open: (handle: BackendHandle) => Stream.Stream<A, E>) =>
    Stream.unwrap(Effect.map(leaseForCall(id), (handle) => open(handle)))

  /** `streamOf` through the circuit of `id`, which guards it up to its first chunk. */
  const guardedStreamOf = <A, E>(
    id: BackendId,
    open: (handle: BackendHandle) => Stream.Stream<A, E>
  ): Stream.Stream<A, E | UnknownBackend | NoAvailableBackend> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const scope = yield* Effect.scope
        const opened = yield* throughCircuit(id, () => openStream(scope, streamOf(id, open)))
        return opened.stream
      }).pipe(Effect.mapError((error) => withoutCircuitError(error)))
    )

  const probe = <A, E>(id: BackendId, ask: (handle: BackendHandle) => Effect.Effect<A, E>) =>
    answerOf<A, E | CircuitBreaker.CircuitBreakerError>(
      id,
      throughCircuit(id, () => withBackend(id, ask))
    )

  /**
   * Puts a question that a call asks several backends to one of them. One that
   * has not answered it after `unreachableAfter`, such as a ComfyUI that is
   * frozen while its machine still takes connections, counts as unreachable, so
   * that it does not hold up what the others say.
   */
  const askBackend = <A, E>(id: BackendId, ask: (handle: BackendHandle) => Effect.Effect<A, E>) =>
    probe(id, (handle) =>
      Effect.timeoutOrElse(ask(handle), {
        duration: handle.connection.unreachableAfter,
        orElse: () => Effect.fail(ComfyHttp.unreachable())
      })
    )

  /**
   * The answers of all the backends that give one; fails when none does. Names
   * no backend on the call's span.
   */
  const askAll = Effect.fnUntraced(function* <A, E>(
    ask: (handle: BackendHandle) => Effect.Effect<A, E>
  ): Effect.fn.Return<
    {
      readonly answers: Array.NonEmptyReadonlyArray<Found<A>>
      readonly errors: ReadonlyArray<E | ComfyRequestError | CircuitBreaker.CircuitBreakerError>
    },
    E | ComfyRequestError | NoAvailableBackend
  > {
    const [answers, errors] = yield* scatter(yield* backends.ids, (id) => askBackend(id, ask))
    return { answers: Array.isReadonlyArrayNonEmpty(answers) ? answers : yield* failWith(errors), errors }
  })

  /** `askAll` for a call that merges the answers, whose span names the backends that gave one. */
  const fanOutRead = <A, E>(ask: (handle: BackendHandle) => Effect.Effect<A, E>) =>
    askAll(ask).pipe(
      Effect.map(({ answers }) => answers),
      Effect.tap((answers) => nameBackends(Array.map(answers, ({ backendId }) => backendId)))
    )

  /**
   * Asks the backends `ids` up to the first that has what `ask` looks for; `ask`
   * succeeds with why a backend has it not, and those misses are the answer when
   * none has it. One that does not answer may have it, so unless another does,
   * this fails with its request error or open circuit.
   */
  const search = Effect.fnUntraced(function* <A, Miss, E>(
    ids: ReadonlyArray<BackendId>,
    ask: (handle: BackendHandle) => Effect.Effect<Result.Result<A, Miss>, E>
  ): Effect.fn.Return<Result.Result<Found<A>, ReadonlyArray<Miss>>, E | ComfyRequestError | NoAvailableBackend> {
    const [answers, errors] = yield* scatter(ids, (id) => askBackend(id, ask), {
      enough: ({ value }) => Result.isSuccess(value)
    })
    const [found, misses] = Array.partition(answers, ({ backendId, value }) =>
      Result.map(value, (has) => ({ backendId, value: has }))
    )
    if (Array.isReadonlyArrayNonEmpty(found)) {
      return Result.succeed(found[0])
    }
    return Array.isReadonlyArrayNonEmpty(errors) ? yield* failWith(errors) : Result.fail(misses)
  })

  /**
   * Looks for something that one backend of the pool has, whatever its storage
   * (a model file, an asset's record). When none has it, fails with the miss
   * that says the most.
   */
  const findFirst = Effect.fnUntraced(function* <A, Miss>(
    ask: (handle: BackendHandle) => Effect.Effect<A, Miss | ComfyRequestError>,
    { isMiss, order }: Misses<Miss>
  ): Effect.fn.Return<Found<A>, Miss | ComfyRequestError | NoAvailableBackend> {
    const found = yield* search(yield* backends.ids, (handle) =>
      Effect.matchEffect(ask(handle), {
        onSuccess: (value) => Effect.succeed(Result.succeed(value)),
        onFailure: (error) => (isMiss(error) ? Effect.succeed(Result.fail(error)) : Effect.fail(error))
      })
    )
    if (Result.isSuccess(found)) {
      return found.success
    }
    const misses = found.failure
    return yield* Effect.fail(Array.isReadonlyArrayNonEmpty(misses) ? Array.min(misses, order) : emptyPool())
  })

  /**
   * Finds the backend with an asset's record, and the record: each backend has
   * a database of its own, and one without the Assets API has no asset.
   */
  const findAsset = (id: AssetId) => findFirst((handle) => handle.procedures.GetAsset({ id }), assetMisses)

  // The backends that say they hold `hash`, or none when every backend that has
  // the Assets API says it does not. One that could not answer may hold it, so
  // unless another does, its failure is the answer. `enough` stops the search.
  const askForHash = Effect.fnUntraced(function* (hash: AssetHash, enough?: (holds: Found<boolean>) => boolean) {
    const [answers, errors] = yield* scatter(
      yield* backends.ids,
      (id) => askBackend(id, (handle) => handle.procedures.HasAssetHash({ hash })),
      enough === undefined ? {} : { enough }
    )
    const holders = Array.filter(answers, ({ value }) => value)
    if (Array.isReadonlyArrayNonEmpty(holders)) {
      return Array.map(holders, ({ backendId }) => backendId)
    }
    // A backend whose Assets API is off holds no asset.
    const unsure = Array.filter(errors, (error) => !isAssetsDisabled(error))
    if (Array.isReadonlyArrayNonEmpty(unsure)) {
      return yield* failWith(unsure)
    }
    return Array.isReadonlyArrayNonEmpty(answers) ? [] : yield* failWith(errors)
  })

  /** Whether a backend of the pool holds the bytes of `hash`, asking up to the first that does. */
  const hasAssetHash = (hash: AssetHash) =>
    Effect.flatMap(
      askForHash(hash, ({ value }) => value),
      (holders) => Effect.as(nameBackends(holders), Array.isReadonlyArrayNonEmpty(holders))
    )

  /** Every backend that holds the bytes of `hash`; `AssetBlobNotFound` when none does. */
  const findHashHolders = (hash: AssetHash) =>
    Effect.filterOrFail(
      askForHash(hash),
      (holders) => Array.isReadonlyArrayNonEmpty(holders),
      () => new AssetBlobNotFound({ hash })
    )

  /** The backends still in the pool that the directory knows to hold `file`. */
  const knownHolders = (file: ImageRef): Effect.Effect<ReadonlyArray<BackendId>> =>
    Effect.flatMap(directory.locateArtifact(file), (ids) => Effect.filter(ids, (id) => backends.has(id)))

  // The backends that have a file at `ref`: each is asked for its first bytes.
  // One that cannot answer may have one too; it is left out when another does, so
  // that a backend out of use does not take every file with it, and nothing is
  // recorded then, so that the next read asks it again.
  const askWhoHolds = Effect.fnUntraced(function* (ref: ImageRef) {
    const { answers, errors } = yield* askAll((handle) => Stream.runHead(handle.procedures.GetImageStream(ref)))
    const holders = Array.map(answers, ({ backendId }) => backendId)
    if (Array.every(errors, (error) => !isCircuitBreakerError(error) && ComfyHttp.isNotFound(error))) {
      yield* Effect.forEach(holders, (id) => directory.recordArtifact(ref, id), { discard: true })
    }
    return holders
  })

  /**
   * The backend whose output or temp file `ref` is, under `storage: "local"`:
   * the one it names (`ImageRef.backend`), the one the directory saw make it, or
   * without either, the only one that has it. Each backend numbers its own
   * outputs, so when several made a file of that name and `ref` says no more,
   * this fails with `BackendRequired` rather than give one of them.
   */
  const findMaker = Effect.fnUntraced(function* (
    procedure: string,
    { backend, filename, subfolder, type }: ImageRef
  ): Effect.fn.Return<BackendId, ComfyRequestError | UnknownBackend | NoAvailableBackend | BackendRequired> {
    const ids = yield* backends.ids
    if (backend !== undefined) {
      return yield* Array.findFirst(ids, (id) => id === backend).pipe(
        Effect.fromOption,
        Effect.mapError(() => new UnknownBackend({ backendId: backend }))
      )
    }
    if (Array.isReadonlyArrayNonEmpty(ids) && ids.length === 1) {
      return ids[0]
    }
    const file: ImageRef = { filename, subfolder, type }
    const known = yield* knownHolders(file)
    const holders = Array.isReadonlyArrayNonEmpty(known) ? known : yield* askWhoHolds(file)
    return holders.length === 1
      ? holders[0]
      : yield* new BackendRequired({ procedure, availableBackends: holders, file })
  })

  // Finds a backend that holds an upload, under `storage: "local"`, with `ask`
  // reading it from one: those the directory knows of first, in order, then the
  // others at once, up to the first that has it, which is recorded. Fails with
  // the 404 of `/view` when no backend has it.
  const findHolder = Effect.fnUntraced(function* <A, E>(
    { filename, subfolder, type }: ImageRequest,
    ask: (id: BackendId) => Effect.Effect<Option.Option<Found<A>>, E | CircuitBreaker.CircuitBreakerError>
  ): Effect.fn.Return<Found<A>, E | NoAvailableBackend> {
    const file: ImageRef = { filename, subfolder, type }
    const known = yield* knownHolders(file)
    const [atKnown, knownErrors] = yield* scatter(known, ask, { concurrency: 1, enough: () => true })
    if (Array.isReadonlyArrayNonEmpty(atKnown)) {
      return atKnown[0]
    }
    const [elsewhere, errors] = yield* scatter(Array.difference(yield* backends.ids, known), ask, {
      enough: () => true
    })
    if (Array.isReadonlyArrayNonEmpty(elsewhere)) {
      yield* directory.recordArtifact(file, elsewhere[0].backendId)
      return elsewhere[0]
    }
    return yield* failWith([...knownErrors, ...errors])
  })

  /** Downloads the upload `ref` from a backend that holds it (`findHolder`). */
  const findImage = (ref: ImageRequest) =>
    findHolder(ref, (id) => probe(id, (handle) => handle.procedures.GetImage(ref)))

  // Streams the upload `ref` from a backend that holds it (`findHolder`). Each
  // backend asked is pulled up to its first chunk (`openStream`), so one without
  // the file answers its 404 before a byte reaches the caller. The first to
  // answer with the file is read; any other that answers with it too has its
  // request closed at once rather than held while the winner is read.
  const streamUpload = (ref: ImageRequest) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const scope = yield* Effect.scope
        const claimed = yield* Ref.make(false)
        const read = (id: BackendId) =>
          Stream.unwrap(Effect.map(backends.get(id), (handle) => handle.procedures.GetImageStream(ref)))
        // Once a stream is open, nothing interrupts the probe before it is
        // claimed or closed, so no request is left open with no one to read it.
        const openAndClaim = (id: BackendId) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.flatMap(restore(openStream(scope, read(id))), (opened) =>
              Effect.flatMap(Ref.getAndSet(claimed, true), (lost) =>
                lost ? Effect.as(opened.close, Option.none()) : Effect.succeedSome(opened.stream)
              )
            )
          )
        const found = yield* findHolder(ref, (id) =>
          Effect.map(
            answerOf(
              id,
              throughCircuit(id, () => openAndClaim(id))
            ),
            (answer) =>
              Option.flatMap(answer, ({ backendId, value }) =>
                Option.map(value, (stream) => ({ backendId, value: stream }))
              )
          )
        )
        return yield* answerFrom(found)
      })
    )

  /**
   * Downloads `ref` in `storage: "local"` mode: an upload from whichever backend
   * holds it (`findImage`), an output from the one that made it (`findMaker`).
   */
  const locateImage = (ref: ImageRequest) =>
    isOnAnyHolder(ref)
      ? Effect.flatMap(findImage(ref), (found) => answerFrom(found))
      : Effect.flatMap(findMaker("GetImage", ref), (id) =>
          withGuardedBackend(id, (handle) => handle.procedures.GetImage(ref))
        )

  /** `locateImage`, streaming the file as `GetImageStream` does. */
  const locateImageStream = (ref: ImageRequest) =>
    isOnAnyHolder(ref)
      ? streamUpload(ref)
      : Stream.unwrap(
          Effect.map(findMaker("GetImageStream", ref), (id) =>
            guardedStreamOf(id, (handle) => handle.procedures.GetImageStream(ref))
          )
        )

  return {
    askBackend,
    fanOutRead,
    findAsset,
    findFirst,
    findHashHolders,
    findImage,
    findMaker,
    guardedStreamOf,
    hasAssetHash,
    knownHolders,
    leaseForCall,
    locateImage,
    locateImageStream,
    search,
    streamOf,
    throughCircuit,
    withBackend,
    withCallBackend,
    withGuardedBackend,
    withGuardedRead
  }
}

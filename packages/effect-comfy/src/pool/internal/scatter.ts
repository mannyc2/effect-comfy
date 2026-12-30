/**
 * Calls to the backends of a pool: to one, through its circuit, and to several
 * at once, for `MultiHost`, `ClusterRpcs` and the pooled procedures.
 */
import { Array, Duration, Effect, Match, Option, Order, Ref, Result, Schema, Sink, Stream } from "effect"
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
import {
  type AssetHash,
  type AssetId,
  filesOf,
  type HistoryEntry,
  type ImageRef,
  type TemplateSource
} from "../../ComfySchema.ts"
import type { ImageRequest } from "../../internal/files.ts"
import * as ComfyHttp from "../../internal/http.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { BackendRequired, NoAvailableBackend, NoBackendReason, UnknownBackend } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { executeWithCircuit, isCircuitBreakerError, openStream, withoutCircuitError } from "./circuit.ts"
import { internalsOf } from "./backendInternals.ts"
import { isOutOfUse } from "./eligibility.ts"

/** Maximum number of backends probed or fanned out to concurrently. */
export const SCATTER_CONCURRENCY = 8

/** How long a run, an upload or a mask waits for a backend to say whether it has a file. */
const PATIENCE = Duration.seconds(5)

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

/**
 * Records that `backendId` has every file of `outputs`. One of the input folder that it had
 * before, as a run may report what it loaded, stays one to replace any of its name if it was.
 */
export const recordFiles = (
  directory: PromptDirectory,
  backendId: BackendId,
  outputs: HistoryEntry["outputs"]
): Effect.Effect<void> =>
  Effect.forEach(
    filesOf(outputs),
    (ref) =>
      Effect.flatMap(directory.getArtifact(ref), (known) =>
        directory.recordArtifact(ref, backendId, {
          replaces: Option.exists(
            known,
            ({ holders, replaces }) => replaces === true && Array.contains(holders, backendId)
          )
        })
      ),
    { discard: true }
  )

/** Records that `backendId` has every file that the prompts of `entries` made. */
export const recordOutputs = (
  directory: PromptDirectory,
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

/** The backends that have a file of one name. */
export interface Holders {
  readonly holders: Array.NonEmptyReadonlyArray<BackendId>
  /** Whether it is one file, which any of them can give. Outputs of one name never are: each backend made its own. */
  readonly isOne: boolean
}

/** One name for a file, however its ref was made. */
export const fileKey = ({ filename, subfolder, type }: ImageRef): string => `${type}\0${subfolder}\0${filename}`

/**
 * One file on one backend, as `BackendInternals.copyGate` keys what writes it
 * there: a copy, or an upload through the pool.
 */
export const copyKey = (file: ImageRef, to: BackendId): string => `${fileKey(file)}\0${to}`

// Whether any backend with a file at `ref` has the file meant: an upload that
// names no backend, which the pool copies under its name.
const isOnAnyHolder = (ref: ImageRef): boolean => ref.type === "input" && ref.backend === undefined

// What a backend answers to a question. One that has not answered it after `unreachableAfter`, or `patience` when that is
// sooner, such as a ComfyUI that is frozen while its machine still takes connections, counts as unreachable.
const waitFor = <A, E>(
  { connection }: BackendHandle,
  asked: Effect.Effect<A, E>,
  patience = connection.unreachableAfter
): Effect.Effect<A, E | ComfyRequestError> =>
  Effect.timeoutOrElse(asked, {
    duration: Duration.min(patience, connection.unreachableAfter),
    orElse: () => Effect.fail(ComfyHttp.unreachable())
  })

// The file at `ref` on a backend, which may take as long for each piece as `waitFor` gives it for an answer.
const streamFile = (
  { connection, procedures }: BackendHandle,
  ref: ImageRequest,
  patience = connection.unreachableAfter
) =>
  Stream.timeoutOrElse(procedures.GetImageStream(ref), {
    duration: Duration.min(patience, connection.unreachableAfter),
    orElse: () => Stream.fail(ComfyHttp.unreachable())
  })

/** The whole file at `ref` on a backend. Fails when it stops coming, so that another that has it can be asked. */
export const readFile = (handle: BackendHandle, ref: ImageRequest) => Stream.mkUint8Array(streamFile(handle, ref))

/** The calls to the backends of one pool, which its clients share. */
export type Scatter = ReturnType<typeof makeScatter>

export const makeScatter = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory,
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
   * Puts a question that a call asks several backends to one of them, which
   * then holds up what the others say for `unreachableAfter` at most.
   */
  const askBackend = <A, E>(id: BackendId, ask: (handle: BackendHandle) => Effect.Effect<A, E>) =>
    probe(id, (handle) => waitFor(handle, ask(handle)))

  // The same for `PATIENCE` at most, and past its circuit: one that is busy then is not out of order.
  const askBriefly: typeof askBackend = (id, ask) =>
    answerOf(
      id,
      withBackend(id, (handle) => waitFor(handle, ask(handle), PATIENCE))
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

  const versionOf = (file: ImageRef) =>
    Effect.map(directory.getArtifact(file), (found) => Option.getOrUndefined(found)?.version)

  // Records that `holders` all have the one file at `file`, unless it was uploaded anew since its version was `before`.
  const recordHolders = (file: ImageRef, [first, ...others]: Holders["holders"], before: number | undefined) =>
    Effect.tx(
      Effect.gen(function* () {
        const known = Option.getOrUndefined(yield* directory.getArtifact(file))
        if (before !== known?.version) {
          return
        }
        yield* directory.recordArtifact(file, first, { replaces: known?.replaces })
        const version = yield* versionOf(file)
        if (version !== undefined) {
          yield* Effect.forEach(others, (id) => directory.recordCopy(file, version, id), { discard: true })
        }
      })
    )

  // Who has `file` by the record. An upload is one file, which its holders share; each backend made its own output.
  const recorded = (file: ImageRef) =>
    Effect.map(knownHolders(file), (holders) =>
      Array.isReadonlyArrayNonEmpty(holders)
        ? Option.some<Holders>({ holders, isOne: file.type === "input" || holders.length === 1 })
        : Option.none()
    )

  // Whether `file` on `id` is `bytes`, read up to the first that differ.
  const isSame = (id: BackendId, file: ImageRef, bytes: Uint8Array) =>
    withBackend(id, (handle) =>
      Stream.run(
        streamFile(handle, file, PATIENCE),
        Sink.reduceWhile(
          () => 0,
          (end) => end >= 0,
          (start, chunk) => (chunk.every((byte, index) => byte === bytes[start + index]) ? start + chunk.length : -1)
        )
      )
    ).pipe(Effect.map((end) => end === bytes.length))

  // Whether `file` is the same on all of `holders`. No, when one can't be read.
  const isOneFile = Effect.fnUntraced(
    function* (file: ImageRef, [first, ...others]: Holders["holders"]) {
      if (Array.isReadonlyArrayEmpty(others)) {
        return true
      }
      const bytes = yield* withBackend(first, (handle) => Stream.mkUint8Array(streamFile(handle, file, PATIENCE)))
      const same = yield* Effect.filter(others, (id) => isSame(id, file, bytes), { concurrency: SCATTER_CONCURRENCY })
      return same.length === others.length
    },
    Effect.orElseSucceed(() => false)
  )

  /**
   * Asks who has a file at `file`, by its first bytes, and records those that
   * say so: those on record, one of which has lost it, or else `ids`. Fails as
   * `failWith` does when none has one.
   *
   * One that is not asked, or does not answer `ask`, may have a file of its own
   * under that name. It is left out then, so that a backend that is
   * down does not take every file with it, and nothing is recorded, so that the
   * next call asks again. Nor are files that differ. Calls that ask at once
   * compare them one after another, and once one has recorded who has the file,
   * the others go by that.
   */
  const askWhoHolds = Effect.fnUntraced(function* (
    file: ImageRef,
    ids: ReadonlyArray<BackendId>,
    ask: typeof askBackend = askBriefly
  ) {
    const before = yield* versionOf(file)
    const known = yield* knownHolders(file)
    const isKnown = Array.isReadonlyArrayNonEmpty(known)
    const [answers, errors] = yield* scatter(isKnown ? known : ids, (id) =>
      ask(id, ({ procedures }) => Stream.runHead(procedures.GetImageStream(file)))
    )
    const holders = Array.map(answers, ({ backendId }) => backendId)
    if (!Array.isReadonlyArrayNonEmpty(holders)) {
      return yield* failWith(errors)
    }
    yield* Effect.asVoid(internalsOf(backends).copyGate(`holders\0${fileKey(file)}`))
    const now = yield* recorded(file)
    if (Option.isSome(now) && before !== (yield* versionOf(file))) {
      return now.value
    }
    const isOne = file.type === "input" ? yield* isOneFile(file, holders) : holders.length === 1
    const areAll =
      isKnown ||
      (ids.length === (yield* backends.ids).length &&
        Array.every(errors, (error) => isComfyRequestError(error) && ComfyHttp.isNotFound(error)))
    if (isOne && areAll) {
      yield* recordHolders(file, holders, before)
    }
    return { holders, isOne }
  }, Effect.scoped)

  /**
   * The backends that have a file at `file`: those on record, which are not
   * asked, or else those of `ids` that say so (`askWhoHolds`). A read of an
   * output has nothing better to do than to wait for them, so it asks with
   * `askBackend`.
   */
  const holdersOf = (
    file: ImageRef,
    ids: ReadonlyArray<BackendId>,
    ask?: typeof askBackend
  ): Effect.Effect<Holders, ComfyRequestError | NoAvailableBackend> =>
    Effect.flatMap(recorded(file), (known) =>
      Option.isSome(known) ? Effect.succeed(known.value) : askWhoHolds(file, ids, ask)
    )

  const inUse = Effect.map(backends.snapshots, (all) =>
    Array.map(
      Array.filter(all, (each) => !isOutOfUse(each)),
      ({ id }) => id
    )
  )

  /**
   * Whom a write asks for a file it has no record of: the backends in use, so
   * that one that is down holds up no upload and no run. Nobody when that is
   * one, which has no other to get a file from.
   */
  const idsInUse = Effect.map(inUse, (ids) => (ids.length > 1 ? ids : []))

  /**
   * The workflow of a saved template that is the same on every backend: only it
   * says which files a run of it loads. All in use are asked at once, or `only`
   * the one that runs it, since a choice by the router would count as a call. The
   * first to answer speaks for all, so that a silent one holds up no run, also
   * when it says that there is no such workflow, or none that can be read. None in
   * a pool of one, which has no other to get a file from.
   */
  const savedWorkflow = Effect.fnUntraced(function* (source: TemplateSource, only: Option.Option<BackendId>) {
    if ((yield* backends.ids).length < 2) {
      return Option.none()
    }
    const read = ({ id }: BackendHandle) =>
      internalsOf(backends)
        .readTemplate(id, source)
        .pipe(
          Effect.map((workflow) => Result.succeed(workflow)),
          Effect.catchTag(["WorkflowNotFound", "PromptValidationError"], (error) => Effect.succeed(Result.fail(error)))
        )
    const [answers, errors] = yield* scatter(
      Option.isSome(only) ? [only.value] : yield* inUse,
      (id) => askBackend(id, (handle) => read(handle)),
      { enough: () => true }
    )
    if (Array.isReadonlyArrayNonEmpty(answers)) {
      return Option.some(yield* Effect.fromResult(answers[0].value))
    }
    return Array.isReadonlyArrayNonEmpty(errors) ? yield* failWith(errors) : Option.none()
  })

  /**
   * What the backends have under the name of an upload: the `same` file, or
   * `another`, as one that can't be read to compare may be. None have none.
   */
  const heldUnder = Effect.fnUntraced(function* (
    file: ImageRef,
    bytes: Uint8Array
  ): Effect.fn.Return<Option.Option<"same" | "another">> {
    const held = yield* Effect.option(holdersOf(file, yield* idsInUse))
    if (Option.isNone(held) || !held.value.isOne) {
      return Option.as(held, "another")
    }
    // The first that has it speaks for all. One on record may have lost it since.
    const [compared, errors] = yield* scatter(held.value.holders, (id) => answerOf(id, isSame(id, file, bytes)), {
      concurrency: 1,
      enough: () => true
    })
    if (Array.isReadonlyArrayNonEmpty(compared)) {
      return Option.some(compared[0].value ? "same" : "another")
    }
    return Array.every(errors, (error) => ComfyHttp.isNotFound(error)) ? Option.none() : Option.some("another")
  })

  /**
   * Who can give an upload to `id`, whose ComfyUI refused a prompt for lacking
   * it, so that what is on record is wrong. Fails when none has it, or when
   * they have several of that name. `id` is one of them when another run that
   * was refused too has had the file copied there by now.
   */
  const heldAnew = Effect.fnUntraced(function* (id: BackendId, file: ImageRef) {
    yield* Effect.asVoid(internalsOf(backends).copyGate(copyKey(file, id)))
    const { holders } = yield* Effect.filterOrFail(askWhoHolds(file, yield* idsInUse), ({ isOne }) => isOne)
    return { file, holders }
  }, Effect.scoped)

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
    const { holders, isOne } = yield* holdersOf(file, ids, (id, ask) => askBackend(id, ask))
    return isOne ? holders[0] : yield* new BackendRequired({ procedure, availableBackends: holders, file })
  })

  // Finds a backend that holds an upload, under `storage: "local"`, with `ask`
  // reading it from one: those the directory knows of first, in order, then the
  // others at once, up to the first that has it. That one is not recorded as a
  // holder: the others were not waited for, and may have another file of that
  // name, which a run would then replace with this one. Fails with the 404 of
  // `/view` when no backend has it.
  const findHolder = Effect.fnUntraced(function* <A, E>(
    { filename, subfolder, type }: ImageRequest,
    ask: (id: BackendId) => Effect.Effect<Option.Option<Found<A>>, E | CircuitBreaker.CircuitBreakerError>
  ): Effect.fn.Return<Found<A>, E | NoAvailableBackend> {
    const known = yield* knownHolders({ filename, subfolder, type })
    const [atKnown, knownErrors] = yield* scatter(known, ask, { concurrency: 1, enough: () => true })
    if (Array.isReadonlyArrayNonEmpty(atKnown)) {
      return atKnown[0]
    }
    const [elsewhere, errors] = yield* scatter(Array.difference(yield* backends.ids, known), ask, {
      enough: () => true
    })
    return Array.isReadonlyArrayNonEmpty(elsewhere) ? elsewhere[0] : yield* failWith([...knownErrors, ...errors])
  })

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
        const read = (id: BackendId) => Stream.unwrap(Effect.map(backends.get(id), (handle) => streamFile(handle, ref)))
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
   * holds it (`findHolder`), an output from the one that made it (`findMaker`).
   */
  const locateImage = (ref: ImageRequest) =>
    isOnAnyHolder(ref)
      ? Effect.flatMap(
          findHolder(ref, (id) => probe(id, (handle) => readFile(handle, ref))),
          (found) => answerFrom(found)
        )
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
    findMaker,
    guardedStreamOf,
    hasAssetHash,
    heldAnew,
    holdersOf,
    idsInUse,
    heldUnder,
    isSame,
    knownHolders,
    leaseForCall,
    locateImage,
    locateImageStream,
    savedWorkflow,
    search,
    streamOf,
    throughCircuit,
    withBackend,
    withCallBackend,
    withGuardedBackend,
    withGuardedRead
  }
}

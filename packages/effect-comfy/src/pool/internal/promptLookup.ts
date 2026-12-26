/**
 * Finds the backend that has a prompt: the one `PromptDirectory` saw it on, or
 * else the one that says so, asking them all.
 *
 * A backend that does not answer may have the prompt. So unless another has
 * it, that failure is the answer, and never that the prompt does not exist or
 * is cancelled: on the first a caller queues it again, and on the second it
 * counts.
 */
import { Array, Effect, Option, Order, Result } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { ComfyRequestError } from "../../ComfyError.ts"
import type { HistoryEntry, PromptId } from "../../ComfySchema.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { NoAvailableBackend, NoBackendReason } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import {
  type Found,
  firstScatterFailure,
  nameBackends,
  recordOutputs,
  SCATTER_CONCURRENCY,
  search,
  withCircuitBackend
} from "./scatter.ts"

type LookupError = ComfyRequestError | NoAvailableBackend

/** Where a prompt is on its backend, with what its history says once it has ended. */
export interface PromptOnBackend {
  readonly place: "running" | "pending" | "finished"
  readonly history: ReadonlyArray<HistoryEntry>
}

const emptyPool = () => new NoAvailableBackend({ reason: NoBackendReason.cases.EmptyPool.make({}) })

const placeOn = (handle: BackendHandle, promptId: PromptId) =>
  Effect.gen(function* () {
    // The queue first: a prompt that ends between the two reads is in the history by then.
    const { pending, running } = yield* handle.procedures.GetQueue(undefined)
    if (Array.some(running, (entry) => entry.promptId === promptId)) {
      return Option.some<PromptOnBackend>({ place: "running", history: [] })
    }
    if (Array.some(pending, (entry) => entry.promptId === promptId)) {
      return Option.some<PromptOnBackend>({ place: "pending", history: [] })
    }
    const history = yield* handle.procedures.GetHistory({ promptId })
    return Array.isReadonlyArrayNonEmpty(history)
      ? Option.some<PromptOnBackend>({ place: "finished", history })
      : Option.none()
  })

export const makePromptLookup = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>
) => {
  // Where the pool sent the prompt, or saw it, on a backend it still has. It is
  // uncertain while ComfyUI has not said that it queued the prompt.
  const recorded = Effect.fnUntraced(function* (promptId: PromptId) {
    const owner = yield* directory.get(promptId)
    return Option.isSome(owner) && (yield* backends.has(owner.value.backendId)) ? owner : Option.none()
  })

  // Says where a prompt was found, and that its outputs are there.
  const record = (
    promptId: PromptId,
    found: Option.Option<Found<Pick<PromptOnBackend, "history">>>
  ): Effect.Effect<void> =>
    Option.match(found, {
      onNone: () => Effect.void,
      onSome: ({ backendId, value: { history } }) =>
        Effect.andThen(
          directory.set(promptId, { backendId, uncertain: false }),
          recordOutputs(directory, backendId, history)
        )
    })

  /** What `ask` gives on the backend that has the prompt, or `None` when none has it. */
  const askOwner = Effect.fnUntraced(function* <A>(
    promptId: PromptId,
    ask: (handle: BackendHandle) => Effect.Effect<Option.Option<A>, ComfyRequestError>
  ): Effect.fn.Return<Option.Option<Found<A>>, LookupError> {
    const owner = yield* recorded(promptId)
    const ids = Option.isSome(owner) && !owner.value.uncertain ? [owner.value.backendId] : yield* backends.ids
    const found = yield* search(backends, breaker, ids, (handle) =>
      Effect.map(ask(handle), (answer) => Result.fromOption(answer, () => undefined))
    )
    return Result.isSuccess(found)
      ? Option.some(found.success)
      : Array.isReadonlyArrayNonEmpty(found.failure)
        ? Option.none()
        : yield* emptyPool()
  })

  /** Which backend has the prompt, and where there. */
  const placeOf = (promptId: PromptId) =>
    Effect.tap(
      askOwner(promptId, (handle) => placeOn(handle, promptId)),
      (found) => record(promptId, found)
    )

  /** Which backend has the prompt. One the pool sent it to is taken at its word, and not asked. */
  const backendOf = Effect.fnUntraced(function* (
    promptId: PromptId
  ): Effect.fn.Return<Option.Option<BackendId>, LookupError> {
    const owner = yield* recorded(promptId)
    return Option.isSome(owner)
      ? Option.some(owner.value.backendId)
      : Option.map(yield* placeOf(promptId), ({ backendId }) => backendId)
  })

  /** The prompt's history, on the backend that has it. */
  const historyOf = (promptId: PromptId) =>
    Effect.tap(
      askOwner(promptId, (handle) =>
        Effect.map(handle.procedures.GetHistory({ promptId }), (entries) =>
          Array.isReadonlyArrayNonEmpty(entries) ? Option.some({ history: entries }) : Option.none()
        )
      ),
      (found) => record(promptId, found)
    )

  /**
   * Has every backend `run` with those of the prompts it has or may have:
   * ComfyUI skips an id it does not know. Fails, once all of them are done,
   * when one that may have a prompt did not answer.
   */
  const sendToOwners = Effect.fnUntraced(function* (
    promptIds: ReadonlyArray<PromptId>,
    run: (handle: BackendHandle, ids: ReadonlyArray<PromptId>) => Effect.Effect<void, ComfyRequestError>
  ): Effect.fn.Return<void, LookupError> {
    if (Array.isReadonlyArrayEmpty(promptIds)) {
      return undefined
    }
    const owned = yield* Effect.forEach(Array.dedupe(promptIds), (promptId) =>
      Effect.map(recorded(promptId), (owner) => ({ promptId, owner }))
    )
    const ids = yield* backends.ids
    if (Array.isReadonlyArrayEmpty(ids)) {
      return yield* emptyPool()
    }
    const batches = Array.filter(
      Array.map(ids, (id) => ({
        id,
        batch: Array.map(
          Array.filter(owned, ({ owner }) => Option.isNone(owner) || owner.value.backendId === id),
          ({ promptId }) => promptId
        )
      })),
      ({ batch }) => Array.isReadonlyArrayNonEmpty(batch)
    )
    yield* nameBackends(
      Array.sort(
        Array.map(batches, ({ id }) => id),
        Order.String
      )
    )
    const [, failures] = yield* Effect.partition(
      batches,
      ({ batch, id }) => withCircuitBackend(backends, breaker, id, (handle) => run(handle, batch)),
      { concurrency: SCATTER_CONCURRENCY }
    )
    return Array.isReadonlyArrayNonEmpty(failures) ? yield* firstScatterFailure(failures) : undefined
  })

  return { askOwner, backendOf, historyOf, placeOf, sendToOwners }
}

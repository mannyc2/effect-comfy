/**
 * The pooled calls in progress, each counted on the backend that runs it.
 *
 * A call has a number of its own, which the backend's record keeps. So to end
 * a call, or to say that its prompt is queued, does nothing on a backend that
 * was registered anew under the same id: that one never had the call.
 */
import { Array, Effect, HashMap, Number, Option, Ref, type Scope, TxRef, TxSubscriptionRef } from "effect"
import { type NoAvailableBackend, UnknownBackend } from "../PoolError.ts"
import type { BackendId, BackendSnapshot } from "../PoolSchema.ts"
import { eligibleAmong } from "./eligibility.ts"
import { type BackendRecord, type Calls, sortedSnapshots, withCalls } from "./poolState.ts"

type Ranked<E> = Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, E | NoAvailableBackend>

/** Orders the backends that may take a call, best first, as `ComfyRouter.route` does. */
export type Rank<E> = (snapshots: ReadonlyArray<BackendSnapshot>) => Ranked<E>

/** Ranks the backends as they are now, and takes a slot of the first that can take the call. */
type Plan = <E>(rank: Rank<E>) => Ranked<E>

/** A call through the pool. It is one of a backend's `inFlight` for as long as it holds a slot there. */
export interface PooledCall {
  /** Takes a slot of `id` until the scope closes, if that backend can take a call. */
  readonly reserve: (id: BackendId) => Effect.Effect<void, UnknownBackend | NoAvailableBackend, Scope.Scope>
  /**
   * Runs `run` in one transaction. The `plan` it is given ranks the backends as
   * they are then, takes a slot of the first that can take the call until the
   * scope closes, and gives that one and those ranked after it, to fail over to.
   */
  readonly reserveRanked: <A, E, R>(run: (plan: Plan) => Effect.Effect<A, E, R>) => Effect.Effect<A, E, R | Scope.Scope>
  /** Takes a slot of `id` until the scope closes, whether or not it can take a call. */
  readonly hold: (id: BackendId) => Effect.Effect<void, never, Scope.Scope>
  /** Says that the call's prompt is in the queue of `id`, which counts it from now on. */
  readonly queued: (id: BackendId) => Effect.Effect<void>
}

type Records = TxSubscriptionRef.TxSubscriptionRef<HashMap.HashMap<BackendId, BackendRecord>>

const change = (records: Records, id: BackendId, next: (calls: Calls) => Calls) =>
  TxSubscriptionRef.update(records, (map) => HashMap.modify(map, id, (record) => withCalls(record, next(record.calls))))

const callOf = (records: Records, call: number): PooledCall => {
  const begin = (id: BackendId) => change(records, id, (calls) => HashMap.set(calls, call, "Sent"))
  const end = (id: BackendId) => change(records, id, (calls) => HashMap.remove(calls, call))

  const reserve = Effect.fnUntraced(function* (id: BackendId) {
    const record = HashMap.get(yield* TxSubscriptionRef.get(records), id)
    if (Option.isNone(record)) {
      return yield* new UnknownBackend({ backendId: id })
    }
    yield* Effect.fromResult(eligibleAmong([record.value.snapshot], { kind: "write" }))
    return yield* begin(id)
  })

  const reserveRanked = Effect.fnUntraced(function* <E>(
    rank: Rank<E>
  ): Effect.fn.Return<Array.NonEmptyReadonlyArray<BackendId>, E | NoAvailableBackend> {
    const map = yield* TxSubscriptionRef.get(records)
    const ranked = Array.dedupe(yield* rank(sortedSnapshots(map)))
    const known = Array.getSomes(Array.map(ranked, (id) => HashMap.get(map, id)))
    const [first] = yield* Effect.fromResult(
      eligibleAmong(
        Array.map(known, ({ snapshot }) => snapshot),
        { kind: "write" }
      )
    )
    yield* begin(first.id)
    // Of those after it, one that is full now may have room by the time it is tried.
    const fromFirst = Array.dropWhile(ranked, (id) => id !== first.id)
    return Array.prepend(Array.drop(fromFirst, 1), first.id)
  })

  return {
    reserve: (id) => Effect.acquireRelease(Effect.tx(reserve(id)), () => end(id)),
    reserveRanked: (run) =>
      Effect.map(
        Effect.acquireRelease(
          Effect.tx(
            Effect.gen(function* () {
              const taken = yield* TxRef.make<ReadonlyArray<BackendId>>([])
              const value = yield* run((rank) =>
                Effect.tap(reserveRanked(rank), ([first]) => TxRef.update(taken, (ids) => Array.append(ids, first)))
              )
              return { value, taken: yield* TxRef.get(taken) }
            })
          ),
          ({ taken }) => Effect.forEach(taken, (id) => end(id), { discard: true })
        ),
        ({ value }) => value
      ),
    hold: (id) => Effect.acquireRelease(begin(id), () => end(id)),
    queued: (id) => change(records, id, (calls) => HashMap.modify(calls, call, () => "Queued"))
  }
}

/** Makes the effect that starts a call among the backends of `records`. */
export const make = (records: Records): Effect.Effect<Effect.Effect<PooledCall>> =>
  Effect.map(Ref.make(0), (last) =>
    Effect.map(
      Ref.updateAndGet(last, (count) => Number.increment(count)),
      (call) => callOf(records, call)
    )
  )

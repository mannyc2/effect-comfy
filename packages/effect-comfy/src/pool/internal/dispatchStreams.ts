/**
 * The pool's live streams, `QueueStatus` and `Events`: those of its backends
 * as one, each from when it joins the pool until it leaves.
 *
 * A backend whose stream fails is left out until it is up again, and the
 * others go on. Only when all of them have failed does the pool's stream fail.
 */
import { Array, Effect, FiberMap, HashMap, Latch, Option, Queue, Result, Stream, SubscriptionRef } from "effect"
import type { Rpc } from "effect/rpc"
import { ConnectionState } from "../../ComfyConnection.ts"
import type { ComfyRequestError } from "../../ComfyError.ts"
import type { ServerEvent } from "../../ComfyEvents.ts"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import type * as ComfySchema from "../../ComfySchema.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import { BackendHealth, type BackendId } from "../PoolSchema.ts"
import { internalsOf } from "./backendInternals.ts"

interface Followed<A> {
  /** Which server the id names (`BackendRecord.server`). */
  readonly server: number
  /** What its stream gave last, or why it failed: nothing before it has done either. */
  readonly last: Option.Option<Result.Result<A, ComfyRequestError>>
}

type AllFollowed<A> = HashMap.HashMap<BackendId, Followed<A>>

/** Waits before a backend's stream is opened again: for a while, then until the backend is up. */
const upAgain = (backends: ComfyBackends["Service"], id: BackendId) =>
  Effect.andThen(
    Effect.sleep("5 seconds"),
    Stream.runHead(
      Stream.filter(backends.changes, (all) =>
        Array.some(
          all,
          (each) =>
            each.id === id &&
            (ConnectionState.guards.Connected(each.connection) || BackendHealth.guards.Healthy(each.health))
        )
      )
    )
  )

/** Runs `read` on each backend while it is in the pool, and keeps what each gave last. */
const followAll = Effect.fnUntraced(function* <A>(
  backends: ComfyBackends["Service"],
  read: (id: BackendId, handle: BackendHandle) => Stream.Stream<A, ComfyRequestError>
) {
  const all = yield* SubscriptionRef.make<AllFollowed<A>>(HashMap.empty())
  const readers = yield* FiberMap.make<BackendId>()
  const started = yield* Latch.make(false)

  const follow = (id: BackendId, server: number): Effect.Effect<void> => {
    const say = (last: Result.Result<A, ComfyRequestError>) =>
      SubscriptionRef.update(all, (each) =>
        HashMap.modify(each, id, (followed) =>
          followed.server === server ? { server, last: Option.some(last) } : followed
        )
      )
    return Effect.scoped(
      Effect.flatMap(backends.get(id), (handle) =>
        Stream.runForEach(read(id, handle), (value) => say(Result.succeed(value)))
      )
    ).pipe(
      Effect.catchTags({
        ComfyRequestError: (error) =>
          say(Result.fail(error)).pipe(
            Effect.andThen(upAgain(backends, id)),
            Effect.andThen(Effect.suspend(() => follow(id, server)))
          ),
        UnknownBackend: () => Effect.void
      })
    )
  }

  const join = Effect.fnUntraced(function* (servers: HashMap.HashMap<BackendId, number>) {
    const before = yield* SubscriptionRef.getAndUpdate(all, (each) =>
      HashMap.map(servers, (server, id) =>
        Option.getOrElse(
          Option.filter(HashMap.get(each, id), (followed) => followed.server === server),
          (): Followed<A> => ({ server, last: Option.none() })
        )
      )
    )
    yield* started.open
    yield* Effect.forEach(
      Array.filter(HashMap.keys(before), (id) => !HashMap.has(servers, id)),
      (id) => FiberMap.remove(readers, id),
      { discard: true }
    )
    yield* Effect.forEach(
      HashMap.entries(servers),
      ([id, server]) =>
        Option.exists(HashMap.get(before, id), (followed) => followed.server === server)
          ? Effect.void
          : FiberMap.run(readers, id, follow(id, server)),
      { discard: true }
    )
  })

  yield* Effect.forkScoped(Stream.runForEach(internalsOf(backends).servers, (servers) => join(servers)))
  yield* started.await
  return Stream.mapEffect(SubscriptionRef.changes(all), (each) => {
    const failures = Array.getSomes(
      Array.map(HashMap.toValues(each), ({ last }) => Option.flatMap(last, (result) => Result.getFailure(result)))
    )
    return Array.isReadonlyArrayNonEmpty(failures) && failures.length === HashMap.size(each)
      ? Effect.fail(failures[0])
      : Effect.succeed(each)
  })
})

/**
 * `project` of the queues of all backends, at each change of one. It waits for
 * a second at most until each has answered, so that the first value is not that
 * of the quickest alone.
 */
export const mergeQueueStatusStreams = <A>(
  backends: ComfyBackends["Service"],
  project: (queues: HashMap.HashMap<BackendId, ComfySchema.Queue>) => A,
  equivalence: (a: A, b: A) => boolean
): Stream.Stream<A, ComfyRequestError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const all = yield* followAll(backends, (id, handle) =>
        Stream.tap(handle.procedures.QueueStatus(undefined), ({ pending, running }) =>
          internalsOf(backends).reportQueue(id, running.length, pending.length)
        )
      )
      const settled = Stream.filter(all, (each) => HashMap.every(each, ({ last }) => Option.isSome(last)))
      yield* Effect.timeoutOption(Stream.runHead(settled), "1 second")
      return all.pipe(
        Stream.map((each) => ({
          isEmptyPool: HashMap.isEmpty(each),
          queues: HashMap.compact(
            HashMap.map(each, ({ last }) => Option.flatMap(last, (result) => Result.getSuccess(result)))
          )
        })),
        // Nothing is known of the queue while no backend has answered.
        Stream.filter(({ isEmptyPool, queues }) => isEmptyPool || !HashMap.isEmpty(queues)),
        Stream.map(({ queues }) => project(queues)),
        Stream.changesWith(equivalence)
      )
    })
  )

/** The events of all backends, as they come. */
export const mergeEventStreams = <A>(
  backends: ComfyBackends["Service"],
  payload: Rpc.Payload<typeof ComfyRpcs.Events>,
  mapEvent: (id: BackendId, event: ServerEvent) => A
): Stream.Stream<A, ComfyRequestError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* Queue.bounded<A>(16)
      const all = yield* followAll(backends, (id, handle) =>
        Stream.drain(Stream.tap(handle.procedures.Events(payload), (event) => Queue.offer(events, mapEvent(id, event))))
      )
      return Stream.merge(Stream.fromQueue(events), Stream.drain(all))
    })
  )

/**
 * Multi-backend live stream fan-in helpers (`QueueStatus` and `Events`) with
 * single-backend error isolation: one failing backend drops out while healthy
 * siblings keep streaming, failing the merged stream only when every live
 * backend fails.
 */
import { Array, Effect, HashMap, Option, Ref, Stream } from "effect"
import type { Rpc } from "effect/rpc"
import type { ComfyRequestError } from "../../ComfyError.ts"
import type { ServerEvent } from "../../ComfyEvents.ts"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import type { Queue } from "../../ComfySchema.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import type { BackendId } from "../PoolSchema.ts"
import { internalsOf } from "./backendInternals.ts"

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
                    internalsOf(backends).reportQueue(id, queue.running.length, queue.pending.length),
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

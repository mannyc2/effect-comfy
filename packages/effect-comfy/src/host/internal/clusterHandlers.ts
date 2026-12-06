/**
 * Handlers for `ClusterRpcs` (read-only cluster telemetry) and
 * `ClusterAdminRpcs` (drain, undrain, reset circuit) mounted on `MultiHost`.
 */
import { Array, DateTime, Effect, HashMap, Match, Option, Record, Ref, Result, Schema, Stream, String } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Reactivity } from "effect/reactivity"
import type { Rpc } from "effect/rpc"
import { ComfyRequestError, PromptNotFound } from "../../ComfyError.ts"
import { type HistoryEntry, type PromptId, type Queue } from "../../ComfySchema.ts"
import * as ComfyHttp from "../../internal/http.ts"
import { makeReactivity } from "../../internal/operations.ts"
import * as ClusterRpcs from "../ClusterRpcs.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import { UnknownBackend } from "../HostError.ts"
import {
  type BackendId,
  BackendStatsResult,
  type ClusterEvent,
  type ClusterHistoryEntry,
  ClusterQueueEntry,
  type PromptLocation,
  type PromptPlace
} from "../HostSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { executeWithCircuit, isCircuitBreakerError } from "./circuit.ts"
import { mergeHistoryFair, recordStreamDrop, recordStreamError, type StreamHealth } from "./dispatch.ts"
import {
  fanOutRead,
  locateHistoryWithBackend,
  type ProbeError,
  recordOutputs,
  SCATTER_CONCURRENCY,
  withBackend,
  withCircuitBackend
} from "./scatter.ts"

const isComfyRequestError = Schema.is(ComfyRequestError)
const sameClusterQueue = Schema.toEquivalence(Schema.Array(ClusterQueueEntry))

const wireSafeStatsReason = (error: ComfyRequestError): string =>
  Match.valueTags(error.reason, {
    ComfyUnreachable: () => "Backend unreachable",
    ErrorStatus: ({ status }) => `HTTP ${status}`,
    InvalidAnswer: () => "Invalid backend response"
  })

const circuitStatsReason = (error: CircuitBreaker.CircuitBreakerError): string =>
  Match.valueTags(error.reason, {
    CircuitOpen: () => "Circuit open",
    CircuitHalfOpen: () => "Circuit half-open",
    CircuitBreakerStoreError: () => "Circuit store error"
  })

const toClusterRequestError = (error: ProbeError): ComfyRequestError =>
  isCircuitBreakerError(error) ? ComfyHttp.unreachable() : error

const firstClusterRequestError = (errors: Array.NonEmptyReadonlyArray<ProbeError>): ComfyRequestError =>
  Option.match(
    Array.findFirst(errors, (error) => !isCircuitBreakerError(error)),
    {
      onSome: (err) => toClusterRequestError(err),
      onNone: () => ComfyHttp.unreachable()
    }
  )

const queueToClusterEntries = (backendId: BackendId, queue: Queue): ReadonlyArray<ClusterQueueEntry> => [
  ...Array.map(queue.running, (entry): ClusterQueueEntry => ({
    backendId,
    state: "running",
    promptId: entry.promptId,
    number: entry.number
  })),
  ...Array.map(queue.pending, (entry): ClusterQueueEntry => ({
    backendId,
    state: "pending",
    promptId: entry.promptId,
    number: entry.number
  }))
]

const flattenClusterQueues = (map: HashMap.HashMap<BackendId, Queue>): ReadonlyArray<ClusterQueueEntry> => {
  const sortedIds = Array.sort(Array.fromIterable(HashMap.keys(map)), String.Order)
  return Array.flatMap(sortedIds, (id) =>
    Option.match(HashMap.get(map, id), {
      onNone: () => Array.empty<ClusterQueueEntry>(),
      onSome: (queue) => queueToClusterEntries(id, queue)
    })
  )
}

const findPromptPlaceOnBackend = (
  backends: ComfyBackends["Service"],
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  id: BackendId,
  promptId: PromptId
): Effect.Effect<
  Option.Option<Option.Option<{ readonly place: PromptPlace; readonly history: ReadonlyArray<HistoryEntry> }>>,
  ProbeError
> =>
  withCircuitBackend(backends, breaker, id, (handle) =>
    Effect.gen(function* () {
      const queue = yield* handle.procedures.GetQueue(undefined)
      if (Array.some(queue.running, (entry) => entry.promptId === promptId)) {
        return Option.some({ place: "running" as const, history: Array.empty<HistoryEntry>() })
      }
      if (Array.some(queue.pending, (entry) => entry.promptId === promptId)) {
        return Option.some({ place: "pending" as const, history: Array.empty<HistoryEntry>() })
      }
      const history = yield* handle.procedures.GetHistory({ promptId })
      return Array.isReadonlyArrayNonEmpty(history)
        ? Option.some({ place: "finished" as const, history })
        : Option.none()
    })
  )

/**
 * Builds the 11 `HostAllClusterRpcs` handlers (8 read-only observability RPCs
 * plus 3 admin control-plane RPCs).
 */
export const makeClusterHandlers = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  reactivity: Option.Option<Reactivity.Reactivity>,
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>
) => {
  const { mutates } = makeReactivity(reactivity)

  const recordHistoryEntries = (id: BackendId, entries: ReadonlyArray<HistoryEntry>): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!Array.isReadonlyArrayNonEmpty(entries)) {
        return
      }
      const recordedAt = yield* DateTime.now
      yield* Effect.forEach(
        entries,
        (entry) => directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
        { discard: true }
      )
      yield* recordOutputs(directory, id, entries)
    })

  return {
    ListBackends: () => backends.snapshots,

    WatchBackends: () => backends.changes,

    GetClusterQueue: (): Effect.Effect<ReadonlyArray<ClusterQueueEntry>, ComfyRequestError> =>
      Effect.gen(function* () {
        const ids = yield* backends.ids
        if (!Array.isReadonlyArrayNonEmpty(ids)) {
          return []
        }
        const answered = yield* fanOutRead(backends, (handle) => handle.procedures.GetQueue(undefined), breaker).pipe(
          Effect.catchTag("NoAvailableBackend", () => Effect.fail(ComfyHttp.unreachable()))
        )
        const recordedAt = yield* DateTime.now
        yield* Effect.forEach(
          answered,
          ({ id, value: queue }) =>
            Effect.andThen(
              backends.reportQueue(id, queue.running.length, queue.pending.length),
              Effect.forEach(
                [...queue.running, ...queue.pending],
                (entry) => directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
                { discard: true }
              )
            ),
          { discard: true }
        )
        return Array.flatMap(answered, ({ id, value: queue }) => queueToClusterEntries(id, queue))
      }),

    ClusterQueueStatus: (): Stream.Stream<ReadonlyArray<ClusterQueueEntry>, ComfyRequestError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ids = yield* backends.ids
          if (!Array.isReadonlyArrayNonEmpty(ids)) {
            return Stream.make(Array.empty<ClusterQueueEntry>())
          }
          const latest = yield* Ref.make(HashMap.empty<BackendId, Queue>())
          const healthRef = yield* Ref.make<StreamHealth>({ live: ids.length, failed: 0, firstError: Option.none() })
          const streams = Array.map(ids, (id) =>
            Stream.unwrap(
              backends.get(id).pipe(
                Effect.map((handle) =>
                  handle.procedures.QueueStatus(undefined).pipe(
                    Stream.mapEffect((queue) =>
                      Effect.andThen(
                        backends.reportQueue(id, queue.running.length, queue.pending.length),
                        Ref.updateAndGet(latest, (map) => HashMap.set(map, id, queue)).pipe(
                          Effect.map((map) => flattenClusterQueues(map))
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
                          return hadEntry ? Stream.make(flattenClusterQueues(yield* Ref.get(latest))) : Stream.empty
                        })
                      )
                    )
                  )
                ),
                Effect.catchTag("UnknownBackend", () => Effect.succeed(recordStreamDrop(healthRef)))
              )
            )
          )
          return Stream.mergeAll(streams, { concurrency: streams.length }).pipe(
            Stream.changesWith((a, b) => sameClusterQueue(a, b))
          )
        })
      ),

    GetClusterHistory: (
      payload: Rpc.Payload<typeof ClusterRpcs.GetClusterHistory>
    ): Effect.Effect<ReadonlyArray<ClusterHistoryEntry>, ComfyRequestError | UnknownBackend> =>
      Effect.gen(function* () {
        if (payload.backendId !== undefined) {
          const id = payload.backendId
          if (!(yield* backends.has(id))) {
            return yield* new UnknownBackend({ backendId: id })
          }
          const entries = yield* Effect.flatMap(backends.circuitKeyFor(id), (key) =>
            executeWithCircuit(
              breaker,
              key,
              withBackend(backends, id, (handle) =>
                handle.procedures.GetHistory({ promptId: payload.promptId, maxItems: payload.maxItems })
              )
            )
          ).pipe(Effect.catchTag("CircuitBreakerError", () => Effect.fail(ComfyHttp.unreachable())))
          yield* recordHistoryEntries(id, entries)
          return Array.map(entries, (entry): ClusterHistoryEntry => ({ backendId: id, entry }))
        }

        if (payload.promptId !== undefined) {
          const found = yield* locateHistoryWithBackend(backends, directory, payload.promptId, breaker).pipe(
            Effect.catchTag("NoAvailableBackend", () => Effect.fail(ComfyHttp.unreachable()))
          )
          return Option.match(found, {
            onNone: () => Array.empty<ClusterHistoryEntry>(),
            onSome: ({ backendId, entries }) =>
              Array.map(entries, (entry): ClusterHistoryEntry => ({ backendId, entry }))
          })
        }

        const ids = yield* backends.ids
        if (!Array.isReadonlyArrayNonEmpty(ids)) {
          return []
        }
        const answered = yield* fanOutRead(
          backends,
          (handle) => handle.procedures.GetHistory({ maxItems: payload.maxItems }),
          breaker
        ).pipe(Effect.catchTag("NoAvailableBackend", () => Effect.fail(ComfyHttp.unreachable())))
        yield* Effect.forEach(answered, ({ id, value: entries }) => recordHistoryEntries(id, entries), {
          discard: true
        })
        return mergeHistoryFair(
          Array.map(answered, ({ id, value: entries }) =>
            Array.map(entries, (entry): ClusterHistoryEntry => ({ backendId: id, entry }))
          ),
          (item) => item.entry.promptId,
          payload.maxItems
        )
      }),

    LocatePrompt: ({
      promptId
    }: {
      readonly promptId: PromptId
    }): Effect.Effect<PromptLocation, PromptNotFound | ComfyRequestError> =>
      Effect.gen(function* () {
        const cached = yield* directory.get(promptId)
        let triedCached: Option.Option<BackendId> = Option.none()
        let cachedAnswered = false
        let cachedError: Option.Option<ProbeError> = Option.none()

        if (Option.isSome(cached) && (yield* backends.has(cached.value.backendId))) {
          const cachedId = cached.value.backendId
          triedCached = Option.some(cachedId)
          const probe = yield* Effect.result(findPromptPlaceOnBackend(backends, breaker, cachedId, promptId))
          if (Result.isSuccess(probe) && Option.isSome(probe.success)) {
            cachedAnswered = true
            const match = probe.success.value
            if (Option.isSome(match)) {
              const recordedAt = yield* DateTime.now
              yield* directory.set(promptId, { backendId: cachedId, uncertain: false, recordedAt })
              if (Array.isReadonlyArrayNonEmpty(match.value.history)) {
                yield* recordOutputs(directory, cachedId, match.value.history)
              }
              return { backendId: cachedId, place: match.value.place }
            }
          } else if (Result.isFailure(probe)) {
            cachedError = Option.some(probe.failure)
          }
        }

        const remaining = Array.filter(yield* backends.ids, (id) => !Option.exists(triedCached, (seen) => seen === id))
        const probes = yield* Effect.forEach(
          remaining,
          (id) =>
            findPromptPlaceOnBackend(backends, breaker, id, promptId).pipe(
              Effect.map((answered) =>
                Option.map(answered, (found) => Option.map(found, (match) => ({ id, ...match })))
              ),
              Effect.result
            ),
          { concurrency: SCATTER_CONCURRENCY }
        )

        const [successes, errors] = Array.separate(probes)
        const answered = Array.getSomes(successes)
        const hit = Array.findFirst(Array.getSomes(answered), () => true)
        if (Option.isSome(hit)) {
          const recordedAt = yield* DateTime.now
          yield* directory.set(promptId, { backendId: hit.value.id, uncertain: false, recordedAt })
          if (Array.isReadonlyArrayNonEmpty(hit.value.history)) {
            yield* recordOutputs(directory, hit.value.id, hit.value.history)
          }
          return { backendId: hit.value.id, place: hit.value.place }
        }

        // If the cached owner failed / had an open circuit (and no other GPU
        // positively found the prompt), or if zero backends answered at all,
        // report the request error rather than a false PromptNotFound.
        if (Option.isSome(cachedError)) {
          return yield* toClusterRequestError(cachedError.value)
        }
        if (!cachedAnswered && Array.isReadonlyArrayEmpty(answered) && Array.isReadonlyArrayNonEmpty(errors)) {
          return yield* firstClusterRequestError(errors)
        }
        return yield* new PromptNotFound({ promptId })
      }),

    GetClusterSystemStats: (): Effect.Effect<Record<BackendId, BackendStatsResult>> =>
      Effect.gen(function* () {
        const ids = yield* backends.ids
        const entries = yield* Effect.forEach(
          ids,
          (id) =>
            Effect.flatMap(backends.circuitKeyFor(id), (key) =>
              executeWithCircuit(
                breaker,
                key,
                withBackend(backends, id, (handle) => handle.procedures.GetSystemStats(undefined))
              )
            ).pipe(
              Effect.map((stats): readonly [BackendId, BackendStatsResult] => [
                id,
                BackendStatsResult.cases.Ok.make({ stats })
              ]),
              Effect.catch((error) => {
                const message = isCircuitBreakerError(error)
                  ? circuitStatsReason(error)
                  : isComfyRequestError(error)
                    ? wireSafeStatsReason(error)
                    : "Backend removed"
                return Effect.succeed([id, BackendStatsResult.cases.Unavailable.make({ message })] as const)
              })
            ),
          { concurrency: SCATTER_CONCURRENCY }
        )
        return Record.fromEntries(entries)
      }),

    ClusterEvents: (
      payload: Rpc.Payload<typeof ClusterRpcs.ClusterEvents>
    ): Stream.Stream<ClusterEvent, ComfyRequestError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ids = yield* backends.ids
          if (!Array.isReadonlyArrayNonEmpty(ids)) {
            return Stream.empty
          }
          const healthRef = yield* Ref.make<StreamHealth>({ live: ids.length, failed: 0, firstError: Option.none() })
          const streams = Array.map(ids, (id) =>
            Stream.unwrap(
              backends.get(id).pipe(
                Effect.map((handle) =>
                  handle.procedures.Events(payload).pipe(
                    Stream.map((event): ClusterEvent => ({ backendId: id, event })),
                    Stream.catchTag("ComfyRequestError", (error) =>
                      Stream.unwrap(
                        Effect.map(recordStreamError(healthRef, error), (terminal) =>
                          Option.isSome(terminal) ? Stream.fail(terminal.value) : Stream.empty
                        )
                      )
                    )
                  )
                ),
                Effect.catchTag("UnknownBackend", () => Effect.succeed(recordStreamDrop(healthRef)))
              )
            )
          )
          return Stream.mergeAll(streams, { concurrency: streams.length })
        })
      ),

    DrainBackend: ({ backendId }: { readonly backendId: BackendId }): Effect.Effect<void, UnknownBackend> =>
      backends.drain(backendId).pipe(mutates([ClusterRpcs.ReactivityKeys.backends])),

    UndrainBackend: ({ backendId }: { readonly backendId: BackendId }): Effect.Effect<void, UnknownBackend> =>
      backends.undrain(backendId).pipe(mutates([ClusterRpcs.ReactivityKeys.backends])),

    ResetCircuit: ({ backendId }: { readonly backendId: BackendId }): Effect.Effect<void, UnknownBackend> =>
      backends.resetCircuit(backendId).pipe(mutates([ClusterRpcs.ReactivityKeys.backends]))
  }
}

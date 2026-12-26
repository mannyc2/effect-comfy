/**
 * Handlers for `ClusterRpcs` (read-only cluster telemetry) and
 * `ClusterAdminRpcs` (drain, undrain, reset circuit) mounted on `MultiHost`.
 */
import { Array, Effect, HashMap, Match, Option, Order, Record, Schema, type Stream, String } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Rpc } from "effect/rpc"
import { ComfyRequestError, PromptNotFound } from "../../ComfyError.ts"
import type { PromptId, Queue } from "../../ComfySchema.ts"
import * as ComfyHttp from "../../internal/http.ts"
import { mutates } from "../../internal/operations.ts"
import type { ComfyBackends } from "../../pool/ComfyBackends.ts"
import { executeWithCircuit, isCircuitBreakerError } from "../../pool/internal/circuit.ts"
import { makeIndexer } from "../../pool/internal/dispatchIndex.ts"
import { mergeHistoryFair } from "../../pool/internal/dispatchMerge.ts"
import { mergeEventStreams, mergeQueueStatusStreams } from "../../pool/internal/dispatchStreams.ts"
import { makePromptLookup } from "../../pool/internal/promptLookup.ts"
import { fanOutRead, SCATTER_CONCURRENCY, withBackend, withGuardedBackend } from "../../pool/internal/scatter.ts"
import { NoAvailableBackend, type UnknownBackend } from "../../pool/PoolError.ts"
import type { BackendId } from "../../pool/PoolSchema.ts"
import type { PromptDirectory } from "../../pool/PromptDirectory.ts"
import * as ClusterRpcs from "../ClusterRpcs.ts"
import {
  BackendStatsResult,
  type ClusterEvent,
  type ClusterHistoryEntry,
  ClusterQueueEntry,
  type PromptLocation
} from "../HostSchema.ts"
import { internalsOf } from "../../pool/internal/backendInternals.ts"

const isComfyRequestError = Schema.is(ComfyRequestError)
const isNoAvailableBackend = Schema.is(NoAvailableBackend)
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

// The cluster's procedures say of a pool that no backend can answer for what
// they say of a ComfyUI that does not.
const orUnreachable = <A, E, R>(asked: Effect.Effect<A, E | NoAvailableBackend, R>) =>
  Effect.catchIf(
    asked,
    (error) => isNoAvailableBackend(error),
    () => Effect.fail(ComfyHttp.unreachable())
  )

const byBackendIdEntry: Order.Order<readonly [BackendId, Queue]> = Order.mapInput(String.Order, ([id]) => id)

const queueToClusterEntries = (backendId: BackendId, queue: Queue): ReadonlyArray<ClusterQueueEntry> => [
  ...Array.map(queue.running, (entry): ClusterQueueEntry => ({
    backendId,
    state: "running",
    promptId: entry.promptId,
    queueNumber: entry.queueNumber
  })),
  ...Array.map(queue.pending, (entry): ClusterQueueEntry => ({
    backendId,
    state: "pending",
    promptId: entry.promptId,
    queueNumber: entry.queueNumber
  }))
]

const flattenClusterQueues = (map: HashMap.HashMap<BackendId, Queue>): ReadonlyArray<ClusterQueueEntry> =>
  Array.flatMap(Array.sort(Array.fromIterable(HashMap.entries(map)), byBackendIdEntry), ([id, queue]) =>
    queueToClusterEntries(id, queue)
  )

/**
 * Builds the 11 `HostAllClusterRpcs` handlers (8 read-only observability RPCs
 * plus 3 admin control-plane RPCs).
 */
export const makeClusterHandlers = (
  backends: ComfyBackends["Service"],
  directory: PromptDirectory["Service"],
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>
) => {
  const changesBackends = mutates(backends.reactivity, [ClusterRpcs.ReactivityKeys.backends])

  const { indexHistoryEntries, indexQueue } = makeIndexer(backends, directory)
  const prompts = makePromptLookup(backends, directory, breaker)

  return {
    ListBackends: () => backends.snapshots,

    WatchBackends: () => backends.changes,

    GetClusterQueue: (): Effect.Effect<ReadonlyArray<ClusterQueueEntry>, ComfyRequestError> =>
      Effect.gen(function* () {
        const ids = yield* backends.ids
        if (!Array.isReadonlyArrayNonEmpty(ids)) {
          return []
        }
        const answered = yield* orUnreachable(
          fanOutRead(backends, (handle) => handle.procedures.GetQueue(undefined), breaker)
        )
        yield* Effect.forEach(answered, ({ id, value: queue }) => indexQueue(id, queue), { discard: true })
        return Array.flatMap(answered, ({ id, value: queue }) => queueToClusterEntries(id, queue))
      }),

    ClusterQueueStatus: (): Stream.Stream<ReadonlyArray<ClusterQueueEntry>, ComfyRequestError> =>
      mergeQueueStatusStreams(
        backends,
        (queues) => flattenClusterQueues(queues),
        (a, b) => sameClusterQueue(a, b)
      ),

    GetClusterHistory: (
      payload: Rpc.Payload<typeof ClusterRpcs.GetClusterHistory>
    ): Effect.Effect<ReadonlyArray<ClusterHistoryEntry>, ComfyRequestError | UnknownBackend> =>
      Effect.gen(function* () {
        if (payload.backendId !== undefined) {
          const id = payload.backendId
          const entries = yield* orUnreachable(
            withGuardedBackend(backends, breaker, id, (handle) =>
              handle.procedures.GetHistory({ promptId: payload.promptId, maxItems: payload.maxItems })
            )
          )
          yield* indexHistoryEntries(id, entries)
          return Array.map(entries, (entry): ClusterHistoryEntry => ({ backendId: id, entry }))
        }

        if (payload.promptId !== undefined) {
          return Option.match(yield* orUnreachable(prompts.historyOf(payload.promptId)), {
            onNone: () => Array.empty<ClusterHistoryEntry>(),
            onSome: ({ backendId, value }) =>
              Array.map(value.history, (entry): ClusterHistoryEntry => ({ backendId, entry }))
          })
        }

        const ids = yield* backends.ids
        if (!Array.isReadonlyArrayNonEmpty(ids)) {
          return []
        }
        const answered = yield* orUnreachable(
          fanOutRead(backends, (handle) => handle.procedures.GetHistory({ maxItems: payload.maxItems }), breaker)
        )
        yield* Effect.forEach(answered, ({ id, value: entries }) => indexHistoryEntries(id, entries), { discard: true })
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
      Effect.flatMap(orUnreachable(prompts.placeOf(promptId)), (found) =>
        Option.match(found, {
          onNone: () => Effect.fail(new PromptNotFound({ promptId })),
          onSome: ({ backendId, value }) => Effect.succeed({ backendId, place: value.place })
        })
      ),

    GetClusterSystemStats: (): Effect.Effect<Record<BackendId, BackendStatsResult>> =>
      Effect.gen(function* () {
        const ids = yield* backends.ids
        const entries = yield* Effect.forEach(
          ids,
          (id) =>
            Effect.flatMap(internalsOf(backends).circuitKeyFor(id), (key) =>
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
      mergeEventStreams(backends, payload, (backendId, event): ClusterEvent => ({ backendId, event })),

    DrainBackend: ({ backendId }: { readonly backendId: BackendId }): Effect.Effect<void, UnknownBackend> =>
      backends.drain(backendId).pipe(changesBackends),

    UndrainBackend: ({ backendId }: { readonly backendId: BackendId }): Effect.Effect<void, UnknownBackend> =>
      backends.undrain(backendId).pipe(changesBackends),

    ResetCircuit: ({ backendId }: { readonly backendId: BackendId }): Effect.Effect<void, UnknownBackend> =>
      backends.resetCircuit(backendId).pipe(changesBackends)
  }
}

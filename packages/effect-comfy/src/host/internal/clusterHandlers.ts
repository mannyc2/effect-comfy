/**
 * Handlers for `ClusterRpcs` (read-only cluster telemetry) and
 * `ClusterAdminRpcs` (drain, undrain, reset circuit) mounted on `MultiHost`.
 */
import { Array, Effect, Match, Option, Record, Schema, type Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Rpc } from "effect/rpc"
import { type ComfyRequestError, PromptNotFound } from "../../ComfyError.ts"
import type { HistoryEntry, PromptId, Queue } from "../../ComfySchema.ts"
import * as ComfyHttp from "../../internal/http.ts"
import { mutates } from "../../internal/operations.ts"
import type { BackendHandle, ComfyBackends } from "../../pool/ComfyBackends.ts"
import { isCircuitBreakerError } from "../../pool/internal/circuit.ts"
import { makeIndexer } from "../../pool/internal/dispatchIndex.ts"
import { mergeHistoryFair, queuesById } from "../../pool/internal/dispatchMerge.ts"
import { mergeEventStreams, mergeQueueStatusStreams } from "../../pool/internal/dispatchStreams.ts"
import { makePromptLookup } from "../../pool/internal/promptLookup.ts"
import { type Found, makeScatter, SCATTER_CONCURRENCY } from "../../pool/internal/scatter.ts"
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

const queueStates = ["running", "pending"] as const

const queueEntries = (backendId: BackendId, queue: Queue): ReadonlyArray<ClusterQueueEntry> =>
  Array.flatMap(queueStates, (state) =>
    Array.map(queue[state], ({ promptId, queueNumber }) => ({ backendId, state, promptId, queueNumber }))
  )

const historyEntries = ({ backendId, value }: Found<ReadonlyArray<HistoryEntry>>): ReadonlyArray<ClusterHistoryEntry> =>
  Array.map(value, (entry) => ({ backendId, entry }))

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

  const { readHistory, readQueue } = makeIndexer(backends, directory)
  const scatter = makeScatter(backends, directory, breaker)
  const prompts = makePromptLookup(backends, directory, scatter)

  // What each backend answers; nothing in a pool without backends.
  const askAll = <A>(ask: (handle: BackendHandle) => Effect.Effect<A, ComfyRequestError>) =>
    Effect.flatMap(backends.ids, (ids): Effect.Effect<ReadonlyArray<Found<A>>, ComfyRequestError> =>
      Array.isReadonlyArrayEmpty(ids) ? Effect.succeed([]) : orUnreachable(scatter.fanOutRead(ask))
    )

  return {
    ListBackends: () => backends.snapshots,

    WatchBackends: () => backends.changes,

    GetClusterQueue: (): Effect.Effect<ReadonlyArray<ClusterQueueEntry>, ComfyRequestError> =>
      Effect.map(
        askAll((handle) => readQueue(handle)),
        (all) => Array.flatMap(all, ({ backendId, value }) => queueEntries(backendId, value))
      ),

    ClusterQueueStatus: (): Stream.Stream<ReadonlyArray<ClusterQueueEntry>, ComfyRequestError> =>
      mergeQueueStatusStreams(
        backends,
        (queues) => Array.flatMap(queuesById(queues), ([id, queue]) => queueEntries(id, queue)),
        (a, b) => sameClusterQueue(a, b)
      ),

    GetClusterHistory: ({
      backendId,
      maxItems,
      promptId
    }: Rpc.Payload<typeof ClusterRpcs.GetClusterHistory>): Effect.Effect<
      ReadonlyArray<ClusterHistoryEntry>,
      ComfyRequestError | UnknownBackend
    > =>
      Effect.gen(function* () {
        if (backendId !== undefined) {
          const value = yield* orUnreachable(
            scatter.withGuardedBackend(backendId, (handle) => readHistory(handle, { promptId, maxItems }))
          )
          return historyEntries({ backendId, value })
        }
        if (promptId !== undefined) {
          const found = yield* orUnreachable(prompts.historyOf(promptId))
          return Option.isSome(found)
            ? historyEntries({ backendId: found.value.backendId, value: found.value.value.history })
            : []
        }
        return mergeHistoryFair(
          Array.map(yield* askAll((handle) => readHistory(handle, { maxItems })), (found) => historyEntries(found)),
          ({ entry }) => entry.promptId,
          maxItems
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
            scatter
              .askBackend(id, (handle) => handle.procedures.GetSystemStats(undefined))
              .pipe(
                Effect.match({
                  onSuccess: (answer) =>
                    Option.match(answer, {
                      onNone: () => BackendStatsResult.cases.Unavailable.make({ message: "Backend removed" }),
                      onSome: ({ value: stats }) => BackendStatsResult.cases.Ok.make({ stats })
                    }),
                  onFailure: (error) =>
                    BackendStatsResult.cases.Unavailable.make({
                      message: isCircuitBreakerError(error) ? circuitStatsReason(error) : wireSafeStatsReason(error)
                    })
                }),
                Effect.map((result) => [id, result] as const)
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

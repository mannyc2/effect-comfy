/**
 * Wire-safe schemas for `ClusterRpcs` telemetry and attribution responses.
 *
 * Core pool schemas (`BackendId`, `BackendTag`, `StorageMode`, `BackendHealth`,
 * `CircuitState`, `BackendSnapshot`, `PromptOwner`, `PromptOwnership`) live in
 * `effect-comfy/pool`'s `PoolSchema`.
 *
 * @since 0.0.3
 */
import { Schema } from "effect"
import { ServerEvent } from "../ComfyEvents.ts"
import { HistoryEntry, PromptId, SystemStats } from "../ComfySchema.ts"
import { BackendId } from "../pool/PoolSchema.ts"

/**
 * Whether a queued prompt on a backend is currently running or pending.
 *
 * @since 0.0.3
 * @category models
 */
export const ClusterQueueState = Schema.Literals(["running", "pending"])

/**
 * @since 0.0.3
 * @category models
 */
export type ClusterQueueState = typeof ClusterQueueState.Type

/**
 * One queue item attributed to its owning `BackendId`, eliminating per-server
 * queue number ambiguity across a multi-GPU pool.
 *
 * @since 0.0.3
 * @category models
 */
export const ClusterQueueEntry = Schema.Struct({
  backendId: BackendId,
  state: ClusterQueueState,
  promptId: PromptId,
  number: Schema.Finite
})

/**
 * @since 0.0.3
 * @category models
 */
export type ClusterQueueEntry = typeof ClusterQueueEntry.Type

/**
 * One history entry paired with the `BackendId` that holds its outputs (for
 * unambiguously fetching outputs in `storage: "local"` mode).
 *
 * @since 0.0.3
 * @category models
 */
export const ClusterHistoryEntry = Schema.Struct({
  backendId: BackendId,
  entry: HistoryEntry
})

/**
 * @since 0.0.3
 * @category models
 */
export type ClusterHistoryEntry = typeof ClusterHistoryEntry.Type

/**
 * Where a located prompt currently sits on its owning backend.
 *
 * @since 0.0.3
 * @category models
 */
export const PromptPlace = Schema.Literals(["running", "pending", "finished"])

/**
 * @since 0.0.3
 * @category models
 */
export type PromptPlace = typeof PromptPlace.Type

/**
 * Result of `ClusterRpcs.LocatePrompt`.
 *
 * @since 0.0.3
 * @category models
 */
export const PromptLocation = Schema.Struct({
  backendId: BackendId,
  place: PromptPlace
})

/**
 * @since 0.0.3
 * @category models
 */
export type PromptLocation = typeof PromptLocation.Type

/**
 * Per-backend outcome in `ClusterRpcs.GetClusterSystemStats` so one offline
 * GPU does not fail the entire cluster stats snapshot.
 *
 * @since 0.0.3
 * @category models
 */
export const BackendStatsResult = Schema.TaggedUnion({
  Ok: { stats: SystemStats },
  Unavailable: { message: Schema.String }
})

/**
 * @since 0.0.3
 * @category models
 */
export type BackendStatsResult = typeof BackendStatsResult.Type

/**
 * One raw ComfyUI WebSocket `ServerEvent` attributed to its originating
 * `BackendId`.
 *
 * @since 0.0.3
 * @category models
 */
export const ClusterEvent = Schema.Struct({
  backendId: BackendId,
  event: ServerEvent
})

/**
 * @since 0.0.3
 * @category models
 */
export type ClusterEvent = typeof ClusterEvent.Type

/**
 * Cluster observability and control-plane RPC contracts for `MultiHost`.
 *
 * Split into two groups so read-only telemetry (`ClusterRpcs`) and destructive
 * admin operations (`ClusterAdminRpcs`) carry distinct middleware before being
 * merged onto `/rpc`:
 *
 * - `HostClusterRpcs`: behind `RpcGuards.BearerToken` and `RpcGuards.HideDefects`.
 * - `HostClusterAdminRpcs`: behind `HostGuards.AdminBearerToken` (which may use
 *   a dedicated `adminToken`) and `RpcGuards.HideDefects`.
 *
 * @since 0.0.3
 */
import { Schema } from "effect"
import { Tool } from "effect/ai"
import { OpenRpc, Rpc, RpcGroup } from "effect/rpc"
import { ComfyRequestError, PromptNotFound } from "../ComfyError.ts"
import * as ComfyRpcs from "../ComfyRpcs.ts"
import { PromptId } from "../ComfySchema.ts"
import { UnknownBackend } from "../pool/PoolError.ts"
import { BackendId, BackendSnapshot } from "../pool/PoolSchema.ts"
import * as RpcGuards from "../RpcGuards.ts"
import * as HostGuards from "./HostGuards.ts"
import {
  BackendStatsResult,
  ClusterEvent,
  ClusterHistoryEntry,
  ClusterQueueEntry,
  PromptLocation
} from "./HostSchema.ts"

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))
const backendId = BackendId.annotate({ description: "A backend's id, from ListBackends" })

/**
 * Reactivity invalidation keys emitted by cluster and prompt mutations.
 * `clusterQueue` and `clusterHistory` alias `ComfyRpcs.ReactivityKeys.queue`
 * and `ComfyRpcs.ReactivityKeys.history` so prompt writes, and a backend whose
 * WebSocket connects, invalidate cluster views automatically. `backends` is
 * for the changes an admin makes; a view of the backends that should follow
 * their connections too also keys on `ComfyRpcs.ReactivityKeys.connection`.
 *
 * @since 0.0.3
 * @category constants
 */
export const ReactivityKeys = {
  backends: "comfy:backends",
  clusterQueue: ComfyRpcs.ReactivityKeys.queue,
  clusterHistory: ComfyRpcs.ReactivityKeys.history
} as const

// -----------------------------------------------------------------------------
// Read-only cluster observability procedures
// -----------------------------------------------------------------------------

/**
 * Current wire-safe health, circuit, queue, and VRAM snapshots for every
 * registered backend in the pool.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const ListBackends = Rpc.make("ListBackends", {
  success: Schema.Array(BackendSnapshot)
})
  .annotate(OpenRpc.Description, "List live health, circuit, queue, and VRAM snapshots for every backend in the pool.")
  .annotate(Tool.Readonly, true)

/**
 * Emits the current backend snapshot list, then every committed change from
 * `ComfyBackends.changes`.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const WatchBackends = Rpc.make("WatchBackends", {
  success: Schema.Array(BackendSnapshot),
  stream: true
})
  .annotate(OpenRpc.Description, "Stream live backend snapshot updates as health, load, or circuit state changes.")
  .annotate(Tool.Readonly, true)

/**
 * Running and pending prompts across all healthy backends, each attributed to
 * its `BackendId`.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const GetClusterQueue = Rpc.make("GetClusterQueue", {
  success: Schema.Array(ClusterQueueEntry),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List running and pending prompts across all backends, attributed by backend id.")
  .annotate(Tool.Readonly, true)

/**
 * Live stream of running and pending prompts across all backends, attributed
 * by `BackendId`.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const ClusterQueueStatus = Rpc.make("ClusterQueueStatus", {
  success: Schema.Array(ClusterQueueEntry),
  error: ComfyRequestError,
  stream: true
})
  .annotate(OpenRpc.Description, "Stream the live cluster queue attributed by backend id.")
  .annotate(Tool.Readonly, true)

/**
 * Finished prompts across the pool (or filtered to one `backendId` or
 * `promptId`), each paired with its owning `BackendId`.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const GetClusterHistory = Rpc.make("GetClusterHistory", {
  payload: {
    promptId: Schema.optional(PromptId).annotate({ description: "Return only this prompt" }),
    backendId: Schema.optional(BackendId).annotate({
      description: "Return only the prompts of this backend: an id from ListBackends"
    }),
    maxItems: Schema.optional(PositiveInt).annotate({
      description: "Return only this many of the newest prompts"
    })
  },
  success: Schema.Array(ClusterHistoryEntry),
  error: Schema.Union([ComfyRequestError, UnknownBackend])
})
  .annotate(OpenRpc.Description, "Read execution history across the pool, attributed by backend id.")
  .annotate(Tool.Readonly, true)

/**
 * Locates which backend owns `promptId` and whether it is running, pending, or
 * finished.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const LocatePrompt = Rpc.make("LocatePrompt", {
  payload: { promptId: PromptId.annotate({ description: "The prompt to look for" }) },
  success: PromptLocation,
  error: Schema.Union([PromptNotFound, ComfyRequestError])
})
  .annotate(OpenRpc.Description, "Find which backend owns a prompt id and whether it is running, pending, or finished.")
  .annotate(Tool.Readonly, true)

/**
 * Per-backend `GET /api/system_stats` across the pool. Offline or circuit-open
 * backends report `Unavailable` rather than failing the whole snapshot.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const GetClusterSystemStats = Rpc.make("GetClusterSystemStats", {
  success: Schema.Record(BackendId, BackendStatsResult)
})
  .annotate(OpenRpc.Description, "Read OS and GPU stats from every backend; offline GPUs report Unavailable.")
  .annotate(Tool.Readonly, true)

/**
 * Live WebSocket `ServerEvent` stream merged across all backends, with each
 * event attributed to its originating `BackendId`.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const ClusterEvents = Rpc.make("ClusterEvents", {
  payload: { previews: Schema.optional(Schema.Boolean).annotate({ description: "Also send live preview images" }) },
  success: ClusterEvent,
  error: ComfyRequestError,
  stream: true
})
  .annotate(OpenRpc.Description, "Stream raw ComfyUI server events from every backend, attributed by backend id.")
  .annotate(Tool.Readonly, true)

// -----------------------------------------------------------------------------
// Admin control-plane procedures
// -----------------------------------------------------------------------------

/**
 * Marks a backend as draining: stops routing new pooled work to it while active
 * runs and streams finish cleanly.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const DrainBackend = Rpc.make("DrainBackend", {
  payload: { backendId },
  error: UnknownBackend
})
  .annotate(OpenRpc.Description, "Drain a backend so no new pooled work routes to it while active streams finish.")
  .annotate(Tool.Destructive, true)

/**
 * Returns a draining backend to active pooled rotation.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const UndrainBackend = Rpc.make("UndrainBackend", {
  payload: { backendId },
  error: UnknownBackend
})
  .annotate(OpenRpc.Description, "Return a drained backend to active rotation.")
  .annotate(Tool.Destructive, true)

/**
 * Resets a backend's circuit breaker and probe failure counter, immediately
 * returning it to Closed state.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const ResetCircuit = Rpc.make("ResetCircuit", {
  payload: { backendId },
  error: UnknownBackend
})
  .annotate(OpenRpc.Description, "Reset a backend's circuit breaker and probe failure state back to Closed.")
  .annotate(Tool.Destructive, true)

// -----------------------------------------------------------------------------
// Groups
// -----------------------------------------------------------------------------

/**
 * Read-only cluster observability procedures (without transport middleware).
 *
 * @since 0.0.3
 * @category groups
 */
export class ClusterRpcs extends RpcGroup.make(
  ListBackends,
  WatchBackends,
  GetClusterQueue,
  ClusterQueueStatus,
  GetClusterHistory,
  LocatePrompt,
  GetClusterSystemStats,
  ClusterEvents
) {}

/**
 * Mutating cluster administration procedures (without transport middleware).
 *
 * @since 0.0.3
 * @category groups
 */
export class ClusterAdminRpcs extends RpcGroup.make(DrainBackend, UndrainBackend, ResetCircuit) {}

/**
 * Combined cluster observability and admin procedures (without transport middleware).
 *
 * @since 0.0.3
 * @category groups
 */
export class AllClusterRpcs extends ClusterRpcs.merge(ClusterAdminRpcs) {}

/**
 * `ClusterRpcs` behind `RpcGuards.BearerToken` and `RpcGuards.HideDefects`.
 *
 * @since 0.0.3
 * @category groups
 */
export class HostClusterRpcs extends ClusterRpcs.middleware(RpcGuards.BearerToken).middleware(RpcGuards.HideDefects) {}

/**
 * `ClusterAdminRpcs` behind `HostGuards.AdminBearerToken` and
 * `RpcGuards.HideDefects`.
 *
 * @since 0.0.3
 * @category groups
 */
export class HostClusterAdminRpcs extends ClusterAdminRpcs.middleware(HostGuards.AdminBearerToken).middleware(
  RpcGuards.HideDefects
) {}

/**
 * Merged host-guarded cluster observability and admin groups as mounted on
 * `MultiHost`'s `/rpc` endpoint.
 *
 * @since 0.0.3
 * @category groups
 */
export class HostAllClusterRpcs extends HostClusterRpcs.merge(HostClusterAdminRpcs) {}

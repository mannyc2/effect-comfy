/**
 * Wire-safe domain schemas for a multi-backend ComfyUI host: opaque backend
 * identifiers, capability tags, health/circuit snapshots, and prompt ownership
 * records.
 *
 * Every snapshot type omits backend URLs, hostnames, ports, and credentials so
 * it can cross trust boundaries safely.
 *
 * @since 0.0.3
 */
import { Schema } from "effect"
import { ConnectionState } from "../ComfyConnection.ts"
import { ServerEvent } from "../ComfyEvents.ts"
import { HistoryEntry, PromptId, SystemStats } from "../ComfySchema.ts"

// -----------------------------------------------------------------------------
// Identifiers
// -----------------------------------------------------------------------------

/**
 * An opaque, URL- and header-safe name for one ComfyUI backend in a pool
 * (such as `gpu-0`, `a100-flux`, or `4090-sdxl`): 1–64 lowercase ASCII
 * letters, digits, `.`, `_` or `-`, starting with a letter or digit.
 *
 * Never carries a URL, slash, whitespace, or control character.
 *
 * **Example** (Validating a backend id)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { HostSchema } from "effect-comfy/host"
 *
 * Schema.is(HostSchema.BackendId)("gpu-0") // => true
 * Schema.is(HostSchema.BackendId)("http://10.0.0.1:8188") // => false
 * ```
 *
 * @since 0.0.3
 * @category identifiers
 */
export const BackendId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/, {
    message: "a backend id must be 1-64 lowercase letters, digits, '.', '_' or '-', starting with a letter or digit"
  })
).pipe(Schema.brand("BackendId"))

/**
 * @since 0.0.3
 * @category identifiers
 */
export type BackendId = typeof BackendId.Type

/**
 * A capability or pool label on a ComfyUI backend (such as `a100`, `flux`,
 * `vram:80gb`, or `pool/fast`): 1–64 lowercase ASCII letters, digits, `.`,
 * `_`, `:`, `/` or `-`, starting with a letter or digit.
 *
 * @since 0.0.3
 * @category identifiers
 */
export const BackendTag = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._:/-]{0,63}$/, {
    message:
      "a backend tag must be 1-64 lowercase letters, digits, '.', '_', ':', '/' or '-', starting with a letter or digit"
  })
).pipe(Schema.brand("BackendTag"))

/**
 * @since 0.0.3
 * @category identifiers
 */
export type BackendTag = typeof BackendTag.Type

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * Whether the ComfyUI backends in a pool have independent local disks (`local`)
 * or share their input/output/userdata storage (`shared`, e.g. NFS/EFS).
 *
 * @since 0.0.3
 * @category models
 */
export const StorageMode = Schema.Literals(["local", "shared"])

/**
 * @since 0.0.3
 * @category models
 */
export type StorageMode = typeof StorageMode.Type

/**
 * Current health state of a ComfyUI backend in the pool.
 *
 * - `Unknown`: not yet probed or connected; eligible for routing.
 * - `Healthy`: reachable and accepting work.
 * - `Degraded`: reachable with reduced confidence (for example reconnecting);
 *   deprioritized behind `Healthy`.
 * - `Unhealthy`: unreachable or circuit open; excluded from pooled routing.
 * - `Draining`: operator-drained; active streams finish cleanly while new
 *   pooled work routes elsewhere.
 *
 * @since 0.0.3
 * @category models
 */
export const BackendHealth = Schema.TaggedUnion({
  Unknown: {},
  Healthy: {},
  Degraded: { reason: Schema.String },
  Unhealthy: { reason: Schema.String },
  Draining: {}
})

/**
 * @since 0.0.3
 * @category models
 */
export type BackendHealth = typeof BackendHealth.Type

/**
 * Circuit-breaker state for one ComfyUI backend.
 *
 * @since 0.0.3
 * @category models
 */
export const CircuitState = Schema.Literals(["Closed", "Open", "HalfOpen"])

/**
 * @since 0.0.3
 * @category models
 */
export type CircuitState = typeof CircuitState.Type

/**
 * Public, wire-safe snapshot of one ComfyUI backend in the pool. Intentionally
 * omits `baseUrl`, credentials, and internal hostnames.
 *
 * @since 0.0.3
 * @category models
 */
export const BackendSnapshot = Schema.Struct({
  id: BackendId,
  health: BackendHealth,
  connection: ConnectionState,
  circuit: Schema.optional(CircuitState),
  weight: Schema.Finite,
  tags: Schema.Array(BackendTag),
  maxQueueDepth: Schema.optional(Schema.Int),
  queueRunning: Schema.Int,
  queuePending: Schema.Int,
  inFlight: Schema.Int,
  vramTotal: Schema.optional(Schema.Finite),
  vramFree: Schema.optional(Schema.Finite),
  comfyuiVersion: Schema.optional(Schema.String),
  lastSeen: Schema.optional(Schema.DateTimeUtc)
})

/**
 * @since 0.0.3
 * @category models
 */
export type BackendSnapshot = typeof BackendSnapshot.Type

/**
 * Ownership record mapping a `PromptId` to the backend that queued or reserved
 * it. `uncertain` is true until ComfyUI confirms queueing or the prompt is
 * observed on that backend, ensuring retries route to the same backend rather
 * than double-queueing onto a second GPU.
 *
 * @since 0.0.3
 * @category models
 */
export const PromptOwner = Schema.Struct({
  backendId: BackendId,
  uncertain: Schema.Boolean,
  recordedAt: Schema.DateTimeUtc
})

/**
 * @since 0.0.3
 * @category models
 */
export type PromptOwner = typeof PromptOwner.Type

/**
 * One prompt recorded in a `PromptDirectory`, paired with its `PromptId`.
 *
 * @since 0.0.3
 * @category models
 */
export const PromptOwnership = Schema.Struct({
  promptId: PromptId,
  ...PromptOwner.fields
})

/**
 * @since 0.0.3
 * @category models
 */
export type PromptOwnership = typeof PromptOwnership.Type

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

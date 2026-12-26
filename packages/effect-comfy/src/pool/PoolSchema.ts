/**
 * Wire-safe domain schemas for a pool of ComfyUI backends: opaque backend
 * identifiers, capability tags, storage mode, health/circuit snapshots, and
 * prompt ownership records.
 *
 * Every snapshot type omits backend URLs, hostnames, ports, and credentials so
 * it can cross trust boundaries safely.
 *
 * @since 0.0.3
 */
import { Schema } from "effect"
import { ConnectionState } from "../ComfyConnection.ts"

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
 * import { PoolSchema } from "effect-comfy/pool"
 *
 * Schema.is(PoolSchema.BackendId)("gpu-0") // => true
 * Schema.is(PoolSchema.BackendId)("http://10.0.0.1:8188") // => false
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
 * or share their input/output/userdata storage (`shared`, e.g. NFS/EFS). With
 * local disks, two backends can have different outputs of one name, which
 * `ImageRef.backend` tells apart.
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
 * `vramTotal` and `vramFree` are the memory of the backend's GPUs together, and
 * absent until a health probe reads it. Both are 0 for a ComfyUI without a GPU,
 * which itself reports the machine's RAM.
 *
 * `inFlight` counts the pooled calls in progress on it, and `inFlightQueued`
 * (since 0.0.12) those of them whose prompt is in ComfyUI's queue by now, so in
 * `queueRunning` and `queuePending` too. What it has to do is
 * `queueRunning + queuePending + inFlight - inFlightQueued`.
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
  inFlightQueued: Schema.optional(Schema.Int),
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

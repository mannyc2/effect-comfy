/**
 * Self-describing tagged errors produced by a multi-backend ComfyUI host.
 *
 * Every error carries only opaque `BackendId`s and structured reasons — never
 * backend URLs, hostnames, ports, or tokens — so it travels safely on the RPC
 * wire via `HostGuards.Routing` middleware.
 *
 * @since 0.0.3
 */
import { Array, Schema } from "effect"
import { BackendId } from "./HostSchema.ts"

/**
 * The caller named a backend (via `x-comfy-backend` or `/backends/:backend/rpc`)
 * that is not registered in the host's pool.
 *
 * @since 0.0.3
 * @category errors
 */
export class UnknownBackend extends Schema.TaggedError<UnknownBackend, { readonly brand: unique symbol }>()(
  "UnknownBackend",
  { backendId: Schema.String }
) {
  /**
   * @since 0.0.3
   */
  override get message(): string {
    return `Unknown ComfyUI backend "${this.backendId}"`
  }
}

/**
 * Structured reason why no backend in the pool could serve a pooled request.
 *
 * @since 0.0.3
 * @category models
 */
export const NoBackendReason = Schema.TaggedUnion({
  EmptyPool: {},
  AllUnhealthy: {},
  AllDraining: {},
  AllBusy: { maxQueueDepth: Schema.optional(Schema.Int) },
  NoMatchingTags: { requiredTags: Schema.Array(Schema.String) },
  NoMatchingCapabilities: { missingNodeClasses: Schema.Array(Schema.String) }
})

/**
 * @since 0.0.3
 * @category models
 */
export type NoBackendReason = typeof NoBackendReason.Type

const describeNoBackend = (reason: NoBackendReason): string =>
  NoBackendReason.match(reason, {
    EmptyPool: () => "No ComfyUI backends are registered in the host pool",
    AllUnhealthy: () => "Every ComfyUI backend in the pool is currently unhealthy",
    AllDraining: () => "Every ComfyUI backend in the pool is currently draining",
    AllBusy: ({ maxQueueDepth }) =>
      maxQueueDepth === undefined
        ? "Every ComfyUI backend in the pool is at capacity"
        : `Every ComfyUI backend in the pool has reached its queue limit (${maxQueueDepth})`,
    NoMatchingTags: ({ requiredTags }) =>
      `No eligible ComfyUI backend carries all required tags: ${Array.join(requiredTags, ", ")}`,
    NoMatchingCapabilities: ({ missingNodeClasses }) =>
      `No eligible ComfyUI backend provides required node classes: ${Array.join(missingNodeClasses, ", ")}`
  })

/**
 * No backend in the pool is eligible to handle a pooled request right now.
 *
 * @since 0.0.3
 * @category errors
 */
export class NoAvailableBackend extends Schema.TaggedError<NoAvailableBackend, { readonly brand: unique symbol }>()(
  "NoAvailableBackend",
  {
    reason: NoBackendReason,
    retryAfterMs: Schema.optional(Schema.Int)
  }
) {
  /**
   * @since 0.0.3
   */
  override get message(): string {
    return describeNoBackend(this.reason)
  }
}

/**
 * A procedure that targets one specific ComfyUI server (such as `ClearQueue`,
 * `ClearHistory`, `FreeMemory`, `Interrupt` without `promptId`,
 * `GetSystemStats`, or unscoped local `*Workflow*` calls) was called without
 * `x-comfy-backend` against a pool with more than one backend.
 *
 * Carries `availableBackends` (opaque `BackendId`s only) so callers can select
 * one without guessing.
 *
 * @since 0.0.3
 * @category errors
 */
export class BackendRequired extends Schema.TaggedError<BackendRequired, { readonly brand: unique symbol }>()(
  "BackendRequired",
  {
    procedure: Schema.String,
    availableBackends: Schema.Array(BackendId)
  }
) {
  /**
   * @since 0.0.3
   */
  override get message(): string {
    const choices = Array.isReadonlyArrayNonEmpty(this.availableBackends)
      ? ` (available: ${Array.join(this.availableBackends, ", ")})`
      : ""
    return `${this.procedure} requires x-comfy-backend when serving multiple ComfyUI servers${choices}`
  }
}

/**
 * The caller exceeded a configured request or admission rate limit on the host.
 *
 * @since 0.0.3
 * @category errors
 */
export class RateLimited extends Schema.TaggedError<RateLimited, { readonly brand: unique symbol }>()("RateLimited", {
  message: Schema.String,
  retryAfterMs: Schema.optional(Schema.Int)
}) {}

/**
 * Union of every host-level routing and admission error carried on the wire by
 * `MultiHostRpcs`.
 *
 * @since 0.0.3
 * @category errors
 */
export const HostError = Schema.Union([UnknownBackend, NoAvailableBackend, BackendRequired, RateLimited])

/**
 * @since 0.0.3
 * @category errors
 */
export type HostError = typeof HostError.Type

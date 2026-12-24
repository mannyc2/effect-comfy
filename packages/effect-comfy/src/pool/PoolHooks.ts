/**
 * Optional lifecycle and routing observability callbacks for `ComfyBackends`
 * and `ComfyPool`, read via `Effect.serviceOption` (matching
 * `ComfyConnection.ConnectionHooks`).
 *
 * Each hook runs inline on the event fiber and must be fast; any failure or
 * defect is logged and ignored (while preserving interruption) so an observer
 * never breaks request handling.
 *
 * @since 0.0.3
 */
import { Cause, Context, Effect, Option } from "effect"
import type { PromptId } from "../ComfySchema.ts"
import type { BackendHealth, BackendId } from "./PoolSchema.ts"

/**
 * Summary of one routing decision made when dispatching against a pool. Its
 * `backendId` is the first of `candidates` in `onRouteDecision`, and the one
 * that took the call in `onRouteSettled`.
 *
 * @since 0.0.3
 * @category models
 */
export interface RouteDecision {
  readonly procedure: string
  readonly backendId: BackendId
  readonly candidates: ReadonlyArray<BackendId>
  readonly pinned: boolean
}

/**
 * A backend's `BackendHealth` that changed.
 *
 * @since 0.0.5
 * @category models
 */
export interface BackendHealthChange {
  readonly backendId: BackendId
  readonly from: BackendHealth
  readonly to: BackendHealth
}

/**
 * One call that moved to the next backend: `procedure` says which, and
 * `promptId` which prompt when the caller gave it an id. `reason` is a short
 * label of why `from` could not take it (`ComfyUnreachable`, `CircuitOpen`).
 *
 * @since 0.0.5
 * @category models
 */
export interface Failover {
  readonly procedure: string
  readonly promptId?: PromptId | undefined
  readonly from: BackendId
  readonly to: BackendId
  readonly reason: string
}

/**
 * Optional callbacks invoked by `ComfyBackends` and `ComfyPool` on health,
 * routing, and failover events.
 *
 * @since 0.0.3
 * @category services
 */
export class PoolHooks extends Context.Service<
  PoolHooks,
  {
    /** Fired whenever a backend's effective `BackendHealth` changes. */
    readonly onBackendHealthChange?: (change: BackendHealthChange) => Effect.Effect<void>
    /** Fired when a pool handler selects a backend for a procedure, before it is tried. */
    readonly onRouteDecision?: (decision: RouteDecision) => Effect.Effect<void>
    /**
     * Fired once for each `onRouteDecision`, when it is settled which backend
     * took the call: the last one tried, which after a failover is not the one
     * decided on. That is when the backend answers, for a stream with its first
     * element, or when the call fails or is interrupted; a call that only one
     * backend may take settles at once. Hooks that wrap other hooks, as
     * `HostObservability.layerMetrics` does, must pass it on.
     *
     * @since 0.0.6
     */
    readonly onRouteSettled?: (decision: RouteDecision) => Effect.Effect<void>
    /** Fired when an `ExecutionPlan` moves from a failed candidate backend to the next one. */
    readonly onFailover?: (failover: Failover) => Effect.Effect<void>
  }
>()("effect-comfy/pool/PoolHooks") {}

/**
 * Invokes an optional hook callback safely: logs and ignores any failure or
 * defect (while preserving fiber interruption) so an observer can never break
 * the caller.
 *
 * @since 0.0.3
 * @category helpers
 */
export const runHook = (
  hooks: Option.Option<PoolHooks["Service"]>,
  invoke: (service: PoolHooks["Service"]) => Effect.Effect<void> | undefined
): Effect.Effect<void> =>
  Option.match(hooks, {
    onNone: () => Effect.void,
    onSome: (service) =>
      Effect.suspend(() => invoke(service) ?? Effect.void).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("PoolHooks callback failed", cause)
        )
      )
  })

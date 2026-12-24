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
 * Summary of one routing decision made when dispatching against a pool.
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
    /** Fired when a pool handler selects a backend for a procedure. */
    readonly onRouteDecision?: (decision: RouteDecision) => Effect.Effect<void>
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

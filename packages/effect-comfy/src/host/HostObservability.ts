/**
 * Observability hooks for a multi-backend ComfyUI host (`MultiHost` and
 * `ComfyBackends`).
 *
 * Provide `HostHooks` as an optional layer (read via `Effect.serviceOption`,
 * matching `ComfyConnection.ConnectionHooks`) to observe backend health
 * transitions, routing decisions, and failover events without coupling the
 * pool or dispatcher to a particular logger or metrics backend.
 *
 * Hook failures are logged and ignored so an observer error can never disrupt
 * routing or health monitoring.
 *
 * @since 0.0.3
 */
import { Cause, Context, Effect, Option } from "effect"
import type { BackendHealth, BackendId } from "./HostSchema.ts"

/**
 * Summary of one routing decision made by `MultiHost`.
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
 * Optional callbacks invoked by `ComfyBackends` and `MultiHost` on lifecycle
 * and routing events.
 *
 * Each hook runs inline on the event fiber and must be fast; any failure or
 * defect is logged and ignored so observers never break request handling.
 *
 * @since 0.0.3
 * @category services
 */
export class HostHooks extends Context.Service<
  HostHooks,
  {
    /** Fired whenever a backend's effective `BackendHealth` changes. */
    readonly onBackendHealthChange?: (id: BackendId, from: BackendHealth, to: BackendHealth) => Effect.Effect<void>
    /** Fired when `MultiHost` selects a backend for a procedure. */
    readonly onRouteDecision?: (decision: RouteDecision) => Effect.Effect<void>
    /** Fired when an `ExecutionPlan` moves from a failed candidate backend to the next one. */
    readonly onFailover?: (from: BackendId, to: BackendId, reason: string) => Effect.Effect<void>
  }
>()("effect-comfy/host/HostHooks") {}

/**
 * Invokes an optional hook callback safely: logs and ignores any failure or
 * defect (while preserving fiber interruption) so an observer can never break
 * the caller.
 *
 * @since 0.0.3
 * @category helpers
 */
export const runHook = (
  hooks: Option.Option<HostHooks["Service"]>,
  invoke: (service: HostHooks["Service"]) => Effect.Effect<void> | undefined
): Effect.Effect<void> =>
  Option.match(hooks, {
    onNone: () => Effect.void,
    onSome: (service) =>
      Effect.suspend(() => invoke(service) ?? Effect.void).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("HostHooks callback failed", cause)
        )
      )
  })

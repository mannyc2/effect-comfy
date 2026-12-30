/**
 * Reports where a pooled call goes to `PoolHooks`: what was decided, before
 * any backend is tried, and then, once, which backend took the call. It
 * changes nothing about the call, whatever a hook does.
 */
import { Effect, Ref } from "effect"
import type { Failover, RouteDecision } from "../PoolHooks.ts"
import type { BackendId } from "../PoolSchema.ts"
import { type Listeners, runHook } from "./hooks.ts"

/** The report of one call, from its decision on. */
export interface RouteReport {
  /** Notes that `id` is tried now. */
  readonly trying: (id: BackendId) => Effect.Effect<void>
  /** Says that the call moves on to another backend. */
  readonly movedOn: (failover: Failover) => Effect.Effect<void>
  /** Says that the backend tried last took the call, the first time it is run. */
  readonly settled: Effect.Effect<void>
}

/** Fires `onRouteDecision`, and gives the report that later fires `onRouteSettled`. */
export const startRoute = Effect.fnUntraced(function* (
  listeners: Listeners,
  decision: RouteDecision
): Effect.fn.Return<RouteReport> {
  // The same hooks from the decision to the end, though others are attached by then, or these detached.
  const told = yield* listeners
  yield* runHook(told, (hooks) => hooks.onRouteDecision?.(decision))
  const tried = yield* Ref.make(decision.backendId)
  const reported = yield* Ref.make(false)
  const report = Effect.flatMap(Ref.get(tried), (backendId) =>
    runHook(told, (hooks) => hooks.onRouteSettled?.({ ...decision, backendId }))
  )
  // The backend may hold the prompt by now, so not even a hook that
  // interrupts itself may turn the call's answer into something else.
  return {
    trying: (id) => Ref.set(tried, id),
    movedOn: (failover) =>
      Effect.uninterruptible(Effect.ignoreCause(runHook(told, (hooks) => hooks.onFailover?.(failover)))),
    settled: Effect.uninterruptible(
      Effect.flatMap(Ref.getAndSet(reported, true), (done) => (done ? Effect.void : Effect.ignoreCause(report)))
    )
  }
})

/** Reports a call that only one backend may take, which settles it at once. */
export const reportOnlyRoute = (
  listeners: Listeners,
  { backendId, pinned, procedure }: Omit<RouteDecision, "candidates">
): Effect.Effect<void> =>
  Effect.flatMap(
    startRoute(listeners, { procedure, backendId, candidates: [backendId], pinned }),
    (route) => route.settled
  )

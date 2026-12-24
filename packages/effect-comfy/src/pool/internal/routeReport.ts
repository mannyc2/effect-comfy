/**
 * Reports where a pooled call goes to `PoolHooks`: what was decided, before
 * any backend is tried, and then, once, which backend took the call. It
 * changes nothing about the call, whatever a hook does.
 */
import { Effect, type Option, Ref } from "effect"
import { type PoolHooks, type RouteDecision, runHook } from "../PoolHooks.ts"
import type { BackendId } from "../PoolSchema.ts"

/** The report of one call, from its decision on. */
export interface RouteReport {
  /** Notes that `id` is tried now. */
  readonly trying: (id: BackendId) => Effect.Effect<void>
  /** Says that the backend tried last took the call, the first time it is run. */
  readonly settled: Effect.Effect<void>
}

/** Fires `onRouteDecision`, and gives the report that later fires `onRouteSettled`. */
export const startRoute = Effect.fnUntraced(function* (
  hooks: Option.Option<PoolHooks["Service"]>,
  decision: RouteDecision
): Effect.fn.Return<RouteReport> {
  yield* runHook(hooks, (service) => service.onRouteDecision?.(decision))
  const tried = yield* Ref.make(decision.backendId)
  const reported = yield* Ref.make(false)
  const report = Effect.flatMap(Ref.get(tried), (backendId) =>
    runHook(hooks, (service) => service.onRouteSettled?.({ ...decision, backendId }))
  )
  return {
    trying: (id) => Ref.set(tried, id),
    // The backend may hold the prompt by now, so not even a hook that
    // interrupts itself may turn the call's answer into something else.
    settled: Effect.uninterruptible(
      Effect.flatMap(Ref.getAndSet(reported, true), (done) => (done ? Effect.void : Effect.ignoreCause(report)))
    )
  }
})

/** Reports a call that only one backend may take, which settles it at once. */
export const reportOnlyRoute = (
  hooks: Option.Option<PoolHooks["Service"]>,
  { backendId, pinned, procedure }: Omit<RouteDecision, "candidates">
): Effect.Effect<void> =>
  Effect.flatMap(startRoute(hooks, { procedure, backendId, candidates: [backendId], pinned }), (route) => route.settled)

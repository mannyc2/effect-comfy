/**
 * Lifecycle and routing observability callbacks for a pool. `layer` attaches
 * them to the `ComfyBackends` it needs, so they hear of every client and host
 * of that pool, and any number of them can be attached. The `hooks` option of a
 * host or client hears of its calls alone.
 *
 * Each hook runs inline on the event fiber and must be fast; any failure or
 * defect is logged and ignored so an observer never breaks request handling.
 * One that interrupts itself in `onRouteDecision` stops the call before it is
 * sent, and nothing anywhere else. Hooks run in the order they were attached,
 * all of them, whatever one of them does.
 *
 * @since 0.0.3
 */
import { Array, Effect, Layer, Ref, type Scope } from "effect"
import type { PromptId } from "../ComfySchema.ts"
import { ComfyBackends } from "./ComfyBackends.ts"
import { internalsOf } from "./internal/backendInternals.ts"
import { oncePerPool } from "./internal/oncePerPool.ts"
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
 * label of why `from` could not take it (`ComfyUnreachable`, `CircuitOpen`, or
 * `PromptValidationError(...)` when it lacks a model that the prompt names).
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
 * Optional callbacks invoked by a pool on health, routing, and failover
 * events.
 *
 * @since 0.0.3
 * @category models
 */
export interface PoolHooks {
  /**
   * Fired whenever a backend's effective `BackendHealth` changes, as a part of
   * that change. Fork what registers or deregisters a backend
   * (`DynamicComfyBackends`): the two would wait for each other.
   */
  readonly onBackendHealthChange?: (change: BackendHealthChange) => Effect.Effect<void>
  /**
   * Fired when a pool handler selects a backend for a procedure, before it is
   * tried: for each run and upload, and for a read that several could answer.
   * Not for a call that goes to all backends (`GetQueue`), to the one that has
   * an asset or a prompt (`GetAsset`), or that looks after one (`ClearQueue`).
   */
  readonly onRouteDecision?: (decision: RouteDecision) => Effect.Effect<void>
  /**
   * Fired once for each `onRouteDecision`, when it is settled which backend
   * took the call: the last one tried, which after a failover is not the one
   * decided on. That is when the backend answers, for a stream with its first
   * element, or when the call fails or is interrupted; a call that only one
   * backend may take settles at once. One that is interrupted while the hooks
   * hear of its decision goes nowhere, and is not settled.
   *
   * @since 0.0.6
   */
  readonly onRouteSettled?: (decision: RouteDecision) => Effect.Effect<void>
  /** Fired when a call moves from a failed candidate backend to the next one. */
  readonly onFailover?: (failover: Failover) => Effect.Effect<void>
}

/**
 * The hooks of one host or client of a pool: its `hooks` option. The health of
 * a backend is the pool's to tell, so `onBackendHealthChange` goes to `layer`.
 *
 * @since 0.0.13
 * @category models
 */
export interface CallHooks extends PoolHooks {
  readonly onBackendHealthChange?: never
}

/**
 * Attaches the hooks that `make` gives to the pool, until the layer's scope
 * closes. A call that is under way then is still told to its end, though what
 * `make` opened is closed by then. One layer attaches once to each pool it is
 * over, however many servers over that pool have it, with what `make` needs from
 * the first of them: give it what lives as long as the pool.
 *
 * They hear of the calls of every client and host of the pool; the `hooks`
 * option of a client or host hears of its own calls alone. They hear of
 * what happens from then on: not of a call under way, nor of an earlier change.
 * The pool checks its backends as soon as it is built, so when `make` takes
 * time, or the layer is built well after the pool, the first
 * `onBackendHealthChange` of a backend (`Unknown` to `Healthy`) may have gone
 * by. `ComfyBackends.snapshots` has the health of each at any time.
 *
 * @since 0.0.13
 * @category layers
 */
export const layerEffect = <E, R>(
  make: Effect.Effect<PoolHooks, E, R>
): Layer.Layer<never, E, ComfyBackends | Exclude<R, Scope.Scope>> =>
  oncePerPool(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const attached = internalsOf(yield* ComfyBackends).hooks
        const own = { hooks: yield* make }
        yield* Effect.acquireRelease(
          Ref.update(attached, (all) => Array.append(all, own)),
          () => Ref.update(attached, (all) => Array.filter(all, (each) => each !== own))
        )
      })
    )
  )

/**
 * Attaches `hooks` to the pool, until the layer's scope closes. Merge it beside
 * the host or the client of the pool, over the same `ComfyBackends`.
 *
 * **Example** (Logging each failover)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer } from "effect"
 * import { ComfyBackends, PoolHooks } from "effect-comfy/pool"
 *
 * const Backends = ComfyBackends.layer({
 *   "gpu-0": { connection: { baseUrl: new URL("http://127.0.0.1:8188") } },
 *   "gpu-1": { connection: { baseUrl: new URL("http://127.0.0.1:8189") } }
 * })
 *
 * const Failovers = PoolHooks.layer({
 *   onFailover: ({ from, to, reason }) => Effect.log(`${from} -> ${to}: ${reason}`)
 * })
 *
 * const Pool = Layer.provideMerge(Failovers, Backends)
 *
 * Layer.isLayer(Pool) // => true
 * ```
 *
 * @since 0.0.13
 * @category layers
 */
export const layer = (hooks: PoolHooks): Layer.Layer<never, never, ComfyBackends> => layerEffect(Effect.succeed(hooks))

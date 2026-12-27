/**
 * Puts together what a pool's client works with: its own router, and the
 * `PromptDirectory` and `CircuitBreaker` that all clients of the pool share.
 */
import { Array, Effect, Formatter, Ref } from "effect"
import * as ComfyConnection from "../../ComfyConnection.ts"
import { ComfyBackends } from "../ComfyBackends.ts"
import * as ComfyRouter from "../ComfyRouter.ts"
import type { CallHooks } from "../PoolHooks.ts"
import type { BackendId, StorageMode } from "../PoolSchema.ts"
import { internalsOf } from "./backendInternals.ts"
import type { Listeners } from "./hooks.ts"

/** Options shared by `ComfyPool` handlers and `MultiHost`. `E` and `R` are those of its `router`. */
export interface PoolDispatchConfig<E = never, R = never> {
  /**
   * Makes what picks the backend of a call: `ComfyRouter.leastLoaded()` by
   * default.
   *
   * @since 0.0.13
   */
  readonly router?: Effect.Effect<ComfyRouter.ComfyRouter, E, R> | undefined
  /**
   * Hear of the calls made through this host or client alone. The pool's own
   * (`PoolHooks.layer`) hear of them too, before these.
   *
   * @since 0.0.13
   */
  readonly hooks?: CallHooks | undefined
  /**
   * Whether backends have independent local disks (`"local"`, default) or
   * share input/output/userdata storage (`"shared"`). Under `"local"`, the
   * pool copies the uploads a write loads to the backend that runs it.
   */
  readonly storage?: StorageMode | undefined
  /**
   * Which backend handles unscoped userdata procedures (`ListWorkflows`,
   * `GetWorkflow`, `SaveWorkflow`, `MoveWorkflow`, `DeleteWorkflow`) when
   * serving multiple backends.
   *
   * Pass a registered `BackendId`, `"shared"` when backends share userdata
   * storage, or omit to require `x-comfy-backend` (in `storage: "shared"`,
   * unscoped userdata defaults to `"shared"`).
   */
  readonly userdataBackend?: BackendId | "shared" | undefined
}

/** Makes the router, in the enclosing scope, and checks `userdataBackend`. */
export const resolvePoolRuntime = Effect.fnUntraced(function* <E = never, R = never>(
  options?: PoolDispatchConfig<E, R>
) {
  const backends = yield* ComfyBackends
  const { breaker, directory, hooks: attached } = internalsOf(backends)
  const own = options?.hooks === undefined ? [] : [{ hooks: options.hooks }]
  const hooks: Listeners = Effect.map(Ref.get(attached), (all) => Array.appendAll(all, own))
  const router = yield* options?.router ?? ComfyRouter.leastLoaded()
  const storage: StorageMode = options?.storage ?? "local"
  const userdataBackend = options?.userdataBackend

  if (userdataBackend !== undefined && userdataBackend !== "shared" && !(yield* backends.has(userdataBackend))) {
    return yield* Effect.die(
      new ComfyConnection.InvalidOption({
        option: "userdataBackend",
        value: Formatter.format(userdataBackend),
        expected: 'a registered BackendId or "shared"'
      })
    )
  }

  return {
    backends,
    directory,
    router,
    hooks,
    breaker,
    storage,
    userdataBackend
  }
})

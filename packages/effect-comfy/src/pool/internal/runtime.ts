/**
 * Resolves the shared optional pool collaborators (`PromptDirectory`,
 * `ComfyRouter`, `PoolHooks`, `CircuitBreaker`, `Reactivity`) and validates
 * `userdataBackend` once so in-process `ComfyPool` and network `MultiHost`
 * always share one `PromptDirectory` and `ComfyRouter` instance.
 */
import { Context, Effect, Formatter, Layer, Option } from "effect"
import { Reactivity } from "effect/reactivity"
import * as ComfyConnection from "../../ComfyConnection.ts"
import { ComfyBackends } from "../ComfyBackends.ts"
import * as ComfyRouter from "../ComfyRouter.ts"
import { PoolHooks } from "../PoolHooks.ts"
import type { BackendId, StorageMode } from "../PoolSchema.ts"
import * as PromptDirectory from "../PromptDirectory.ts"

/** Options shared by `ComfyPool` handlers and `MultiHost`. */
export interface PoolDispatchConfig {
  /**
   * Whether backends have independent local disks (`"local"`, default) or
   * share input/output/userdata storage (`"shared"`).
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

/** Resolves pool collaborators from context, building defaults in the enclosing scope. */
export const resolvePoolRuntime = Effect.fnUntraced(function* (options?: PoolDispatchConfig) {
  const backends = yield* ComfyBackends
  const existingDirectory = yield* Effect.serviceOption(PromptDirectory.PromptDirectory)
  const directory = Option.isSome(existingDirectory)
    ? existingDirectory.value
    : Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory)
  const existingRouter = yield* Effect.serviceOption(ComfyRouter.ComfyRouter)
  const router = Option.isSome(existingRouter)
    ? existingRouter.value
    : Context.get(yield* Layer.build(ComfyRouter.layerLeastLoaded()), ComfyRouter.ComfyRouter)
  const hooks = yield* Effect.serviceOption(PoolHooks)
  const breaker = yield* backends.circuitBreaker
  const reactivity = yield* Effect.serviceOption(Reactivity.Reactivity)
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

  return { backends, directory, router, hooks, breaker, reactivity, storage, userdataBackend }
})

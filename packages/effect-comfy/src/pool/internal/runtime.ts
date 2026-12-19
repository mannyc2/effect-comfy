/**
 * Resolves the optional pool collaborators (`PromptDirectory`, `ComfyRouter`,
 * `PoolHooks`, `CircuitBreaker`, `Reactivity`) and validates
 * `userdataBackend`. The defaults a pool falls back to, and its per-prompt
 * queue gate, come from `layerShared`, built once per layer graph, so every
 * consumer of a pool built together (`ComfyPool`'s clients, `MultiHost`,
 * `ClusterClient.layerControl`) shares them.
 */
import { Context, Effect, Formatter, HashMap, type Latch, Layer, Option, Ref } from "effect"
import { Reactivity } from "effect/reactivity"
import * as ComfyConnection from "../../ComfyConnection.ts"
import type { PromptId } from "../../ComfySchema.ts"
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

/**
 * What every consumer of a pool must share: the `PromptDirectory` and
 * `ComfyRouter` used when none is provided, and the prompts whose first
 * `POST /prompt` is in flight, which the queue gate makes duplicates wait for.
 * Separate directories or gates would let one prompt id be queued on two
 * backends.
 */
export class PoolShared extends Context.Service<
  PoolShared,
  {
    readonly directory: PromptDirectory.PromptDirectory["Service"]
    readonly router: ComfyRouter.ComfyRouter["Service"]
    readonly pendingQueue: Ref.Ref<HashMap.HashMap<PromptId, Latch.Latch>>
  }
>()("effect-comfy/pool/internal/PoolShared") {}

/**
 * Built once per layer graph: a module-level layer is memoized by reference,
 * so the consumers that provide it share one instance. Several pools built in
 * one graph share it too; give each its own `PromptDirectory` then, since
 * uploads are found by file name.
 */
export const layerShared: Layer.Layer<PoolShared> = Layer.effect(
  PoolShared,
  Effect.gen(function* () {
    return PoolShared.of({
      directory: yield* PromptDirectory.PromptDirectory,
      router: yield* ComfyRouter.ComfyRouter,
      pendingQueue: yield* Ref.make(HashMap.empty<PromptId, Latch.Latch>())
    })
  })
).pipe(Layer.provide(Layer.mergeAll(PromptDirectory.layerMemory(), ComfyRouter.layerLeastLoaded())))

/** Resolves pool collaborators from context, falling back to the shared defaults. */
export const resolvePoolRuntime = Effect.fnUntraced(function* (options?: PoolDispatchConfig) {
  const backends = yield* ComfyBackends
  const shared = yield* PoolShared
  const directory = Option.getOrElse(
    yield* Effect.serviceOption(PromptDirectory.PromptDirectory),
    () => shared.directory
  )
  const router = Option.getOrElse(yield* Effect.serviceOption(ComfyRouter.ComfyRouter), () => shared.router)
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

  return {
    backends,
    directory,
    router,
    hooks,
    breaker,
    reactivity,
    storage,
    userdataBackend,
    pendingQueue: shared.pendingQueue
  }
})

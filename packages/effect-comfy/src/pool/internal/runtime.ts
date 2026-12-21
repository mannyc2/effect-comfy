/**
 * Resolves the optional pool collaborators (`PromptDirectory`, `ComfyRouter`,
 * `PoolHooks`, `CircuitBreaker`, `Reactivity`) and validates
 * `userdataBackend`. Without a `PromptDirectory`, a pool's clients use the
 * one its `ComfyBackends` holds, so every client of one pool shares it.
 */
import { Context, Effect, Formatter, Layer, Option } from "effect"
import { Reactivity } from "effect/reactivity"
import * as ComfyConnection from "../../ComfyConnection.ts"
import { ComfyBackends } from "../ComfyBackends.ts"
import * as ComfyRouter from "../ComfyRouter.ts"
import { PoolHooks } from "../PoolHooks.ts"
import type { BackendId, StorageMode } from "../PoolSchema.ts"
import * as PromptDirectory from "../PromptDirectory.ts"
import { canonicalRef } from "./uploads.ts"

/** Options shared by `ComfyPool` handlers and `MultiHost`. */
export interface PoolDispatchConfig {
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

// ComfyUI answers an upload with the subfolder as it was sent (`pets/`) and a
// run names the file `pets/cat.png`: every directory, a caller's own included,
// sees one ref for one file. Each method is called on `directory` itself, which
// may be a class instance whose methods live on its prototype.
const canonicalArtifacts = (
  directory: PromptDirectory.PromptDirectory["Service"]
): PromptDirectory.PromptDirectory["Service"] =>
  PromptDirectory.PromptDirectory.of({
    getOrReserve: (promptId, choose) => directory.getOrReserve(promptId, choose),
    get: (promptId) => directory.get(promptId),
    set: (promptId, owner) => directory.set(promptId, owner),
    release: (promptId, backendId) => directory.release(promptId, backendId),
    evict: (promptId, backendId) => directory.evict(promptId, backendId),
    recordArtifact: (ref, backendId) => directory.recordArtifact(canonicalRef(ref), backendId),
    recordCopy: (ref, version, to) => directory.recordCopy(canonicalRef(ref), version, to),
    getArtifact: (ref) => directory.getArtifact(canonicalRef(ref)),
    locateArtifact: (ref) => directory.locateArtifact(canonicalRef(ref))
  })

/** Resolves pool collaborators from context, building defaults in the enclosing scope. */
export const resolvePoolRuntime = Effect.fnUntraced(function* (options?: PoolDispatchConfig) {
  const backends = yield* ComfyBackends
  const directory = canonicalArtifacts(
    Option.getOrElse(yield* Effect.serviceOption(PromptDirectory.PromptDirectory), () => backends.directory)
  )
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

  return {
    backends,
    directory,
    router,
    hooks,
    breaker,
    reactivity,
    storage,
    userdataBackend
  }
})

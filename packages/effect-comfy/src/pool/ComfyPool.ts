/**
 * In-process multi-backend RPC handlers and clients over `ComfyBackends` — no
 * HTTP server, WebSocket proxy, or bearer token required.
 *
 * - `layerHandlers` implements `PooledRpcs` (`ComfyRpcs` wrapped with
 *   `PoolRouting.Routing`).
 * - `layerClient` provides `PoolClient` in-process, preserving typed
 *   `PoolError`s (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`)
 *   for `Effect.catchTag`.
 * - `layerComfyClient` (and `toComfyClient`) adapts `PoolClient` into a
 *   location-transparent `ComfyClient` so programs written against
 *   `ComfyClient` move from 1 GPU to N GPUs simply by swapping the layer.
 *
 * @since 0.0.3
 */
import { Context, Effect, Layer, Match } from "effect"
import type { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import * as ComfyClient from "../ComfyClient.ts"
import { ComfyRpcs } from "../ComfyRpcs.ts"
import * as InProcess from "../internal/inProcess.ts"
import { mapFlatClientErrors } from "../internal/remoteClient.ts"
import { ComfyBackends } from "./ComfyBackends.ts"
import { makeHandlers } from "./internal/dispatch.ts"
import { layerShared, type PoolDispatchConfig, resolvePoolRuntime } from "./internal/runtime.ts"
import { toComfyRequestError } from "./PoolError.ts"
import * as PoolRouting from "./PoolRouting.ts"

/**
 * `ComfyRpcs` wrapped with `PoolRouting.Routing` (no transport auth or
 * `HideDefects` middleware). Used directly for in-process pooled clients and
 * wrapped further by `MultiHost` for network serving.
 *
 * @since 0.0.3
 * @category groups
 */
export class PooledRpcs extends ComfyRpcs.middleware(PoolRouting.Routing) {}

/**
 * Storage and userdata routing options for `ComfyPool` handler and client
 * layers.
 *
 * @since 0.0.3
 * @category models
 */
export interface Options extends PoolDispatchConfig {}

/**
 * Flat in-process RPC client for `PooledRpcs`, keeping every `PoolError`
 * (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`) typed directly
 * in each procedure's error channel for `Effect.catchTag`.
 *
 * @since 0.0.3
 * @category services
 */
export class PoolClient extends Context.Service<
  PoolClient,
  RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof PooledRpcs>>
>()("effect-comfy/pool/PoolClient") {}

type PooledDeclared = Rpc.Error<RpcGroup.Rpcs<typeof PooledRpcs>>
type ComfyDeclared = Rpc.Error<RpcGroup.Rpcs<typeof ComfyRpcs>>

const mapPoolError = (error: PooledDeclared): Effect.Effect<never, ComfyDeclared> =>
  Match.value(error).pipe(
    Match.tags({
      UnknownBackend: (err) => Effect.fail(toComfyRequestError(err)),
      BackendRequired: (err) => Effect.fail(toComfyRequestError(err)),
      NoAvailableBackend: (err) => Effect.fail(toComfyRequestError(err))
    }),
    Match.orElse((rest) => Effect.fail(rest))
  )

/**
 * Implements `PooledRpcs` against the provided `ComfyBackends` pool.
 *
 * Reads optional services via `Effect.serviceOption`:
 * - `PromptDirectory` (defaults to `PromptDirectory.layerMemory()`)
 * - `ComfyRouter` (defaults to `ComfyRouter.layerLeastLoaded()`)
 * - `PoolHooks` (opt-in observability callbacks)
 * - `Reactivity` (opt-in cache invalidation)
 *
 * The default `PromptDirectory` and `ComfyRouter` are made once per layer
 * graph and shared by every pool consumer built in it (`layerClient`,
 * `layerComfyClient`, `MultiHost.layer`, `ClusterClient.layerControl`), so a
 * prompt id reaches one backend whichever of them sends it. Two pools in one
 * graph need a `PromptDirectory` each.
 *
 * Also reads the `CircuitBreaker` configured on `ComfyBackends` when present.
 * Dies with `ComfyConnection.InvalidOption` when `userdataBackend` names an
 * unregistered backend id.
 *
 * A write that runs a prompt (`QueuePrompt`, `Run`, `RunTemplate`) goes to the
 * first of: the backend `x-comfy-backend` names; under `storage: "local"`, the
 * backend holding the saved template it runs, then the one backend holding
 * every file it loads that was uploaded through the pool; else the backend
 * `ComfyRouter` ranks first. When the router ranks by affinity
 * (`ComfyRouter.layerConsistentHash`) and the call carries no
 * `x-comfy-affinity`, a `RunTemplate` is described on one backend first, so it
 * gets the key its model loaders make, as `Run` gets one from its workflow.
 *
 * Under `storage: "local"`, `UploadMask` goes to the backend holding its
 * original. When the pool has no record of it, the backends are asked for it
 * (`GET /view`, which downloads it), and the mask fails with that 404 when
 * none has it: ComfyUI would answer 200 and store nothing.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerHandlers = (
  options?: Options
): Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof PooledRpcs>>, never, ComfyBackends> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const runtime = yield* resolvePoolRuntime(options)
      const handlers = makeHandlers(runtime.backends, runtime.directory, runtime.reactivity, {
        storage: runtime.storage,
        userdataBackend: runtime.userdataBackend,
        router: runtime.router,
        breaker: runtime.breaker,
        hooks: runtime.hooks,
        pendingQueue: runtime.pendingQueue
      })
      return PooledRpcs.toLayer(PooledRpcs.of(handlers))
    })
  ).pipe(Layer.provide(layerShared))

/**
 * Provides an in-process `PoolClient` wired straight to `layerHandlers` and
 * `PoolRouting.layerRouting` with no serialization or network hop.
 *
 * Per-call routing headers (`PoolRouting.withBackend`, `PoolRouting.withTags`,
 * `PoolRouting.withAffinity`) flow through `RpcClient.CurrentHeaders` just as
 * they do over a remote host.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerClient = (options?: Options): Layer.Layer<PoolClient, never, ComfyBackends> =>
  Layer.unwrap(
    Effect.map(ComfyBackends, (backends) =>
      Layer.effect(PoolClient, InProcess.makeClient(PooledRpcs)).pipe(
        Layer.provide([layerHandlers(options), PoolRouting.layerRouting({ hasBackend: (id) => backends.has(id) })])
      )
    )
  )

/**
 * Adapts a `PoolClient` into a location-transparent `ComfyClient`, mapping
 * pool errors (`UnknownBackend` → 404, `BackendRequired` → 400,
 * `NoAvailableBackend` → 503) into `ComfyRequestError`.
 *
 * @since 0.0.3
 * @category layers
 */
export const toComfyClient: Layer.Layer<ComfyClient.ComfyClient, never, PoolClient> = Layer.effect(
  ComfyClient.ComfyClient,
  Effect.map(PoolClient, (client) =>
    mapFlatClientErrors<RpcGroup.Rpcs<typeof PooledRpcs>, never, RpcGroup.Rpcs<typeof ComfyRpcs>>(client, (error) =>
      mapPoolError(error)
    )
  )
)

/**
 * Provides a location-transparent in-process `ComfyClient` backed by
 * `ComfyBackends`. Programs written against `ComfyClient` scale from one
 * server to a pool simply by swapping `ComfyClient.layer` for this layer.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerComfyClient = (options?: Options): Layer.Layer<ComfyClient.ComfyClient, never, ComfyBackends> =>
  toComfyClient.pipe(Layer.provide(layerClient(options)))

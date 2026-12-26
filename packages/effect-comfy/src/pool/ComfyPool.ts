/**
 * In-process multi-backend RPC handlers and clients over `ComfyBackends` — no
 * HTTP server, WebSocket proxy, or bearer token required.
 *
 * - `layerHandlers` implements `PooledRpcs` (`ComfyRpcs` wrapped with
 *   `PoolRouting.Routing`).
 * - `layerClient` provides `PoolClient` in-process, preserving typed
 *   `PoolError`s (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`,
 *   `UploadNotCopied`) for `Effect.catchTag`.
 * - `layerComfyClient` (and `toComfyClient`) adapts `PoolClient` into a
 *   location-transparent `ComfyClient` so programs written against
 *   `ComfyClient` move from 1 GPU to N GPUs simply by swapping the layer.
 *
 * Unless the backends share their storage, each has an output folder of its
 * own, and each makes a `ComfyUI_00001_.png`. A run's outputs say which
 * backend made each file (`ImageRef.backend`), so hand `GetImage` the ref as it
 * came, and keep `backend` when you store one. A workflow has no place for it:
 * send a run that loads an earlier run's output to that backend, with
 * `PoolRouting.withBackend(image.backend)`. A name that could be several files
 * fails with `BackendRequired`.
 *
 * A call about a prompt the pool has no record of asks every backend. While
 * one of them does not answer and no other has the prompt, the call fails with
 * that backend's error, since it may have it: "no such prompt" is what they
 * all said.
 *
 * A call that asks several backends goes by the others once one has not
 * answered for its `unreachableAfter` (30 seconds by default), as when its
 * ComfyUI is frozen.
 *
 * @since 0.0.3
 */
import { Context, Effect, Layer, Match } from "effect"
import type { Rpc, RpcGroup } from "effect/rpc"
import * as ComfyClient from "../ComfyClient.ts"
import { ComfyRpcs } from "../ComfyRpcs.ts"
import * as InProcess from "../internal/inProcess.ts"
import { mapFlatClientErrors } from "../internal/remoteClient.ts"
import { ComfyBackends } from "./ComfyBackends.ts"
import { makeHandlers } from "./internal/dispatch.ts"
import { type PoolDispatchConfig, resolvePoolRuntime } from "./internal/runtime.ts"
import { toComfyRequestError } from "./PoolError.ts"
import * as PoolRouting from "./PoolRouting.ts"
import type { Client, CallError } from "../internal/erasedRpc.ts"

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
 * (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`,
 * `UploadNotCopied`) typed directly in each procedure's error channel for
 * `Effect.catchTag`.
 *
 * @since 0.0.3
 * @category services
 */
export class PoolClient extends Context.Service<PoolClient, Client<RpcGroup.Rpcs<typeof PooledRpcs>>>()(
  "effect-comfy/pool/PoolClient"
) {}

type PooledDeclared = CallError<RpcGroup.Rpcs<typeof PooledRpcs>>
type ComfyDeclared = CallError<RpcGroup.Rpcs<typeof ComfyRpcs>>

const mapPoolError = (error: PooledDeclared): Effect.Effect<never, ComfyDeclared> =>
  Match.value(error).pipe(
    Match.tags({
      UnknownBackend: (err) => Effect.fail(toComfyRequestError(err)),
      BackendRequired: (err) => Effect.fail(toComfyRequestError(err)),
      NoAvailableBackend: (err) => Effect.fail(toComfyRequestError(err)),
      UploadNotCopied: (err) => Effect.fail(toComfyRequestError(err))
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
 *
 * Without a `PromptDirectory`, it uses the one `ComfyBackends` holds, and it
 * queues a prompt id through the pool's own gate, so every client of one
 * pool (`ComfyPool.layerClient`, `ComfyPool.layerComfyClient`,
 * `MultiHost.layer`, `ClusterClient.layerControl`) sends a prompt id to one
 * backend, once, whichever of them sends it.
 *
 * Also reads the `CircuitBreaker` configured on `ComfyBackends` when present.
 * Writes invalidate `ComfyRpcs.ReactivityKeys` in the pool's
 * `ComfyBackends.reactivity`.
 *
 * Dies with `ComfyConnection.InvalidOption` when `userdataBackend` names an
 * unregistered backend id.
 *
 * A write that runs a prompt (`QueuePrompt`, `Run`, `RunTemplate`) goes to the
 * first of: the backend `x-comfy-backend` names; under `storage: "local"`, the
 * backend holding the saved template it runs; else the backend `ComfyRouter`
 * ranks first, failing over down its ranking. A backend chosen for its
 * template still goes past the router alone, which can refuse it
 * (`x-comfy-tags`, health, capabilities): a new prompt then fails with the
 * router's `NoAvailableBackend`, since no other backend has the template. A
 * prompt id the pool already placed goes back to its backend without asking.
 *
 * Under `storage: "local"`, the files a write loads that were uploaded
 * through the pool go with it: before the write is queued on a backend, each
 * one that backend lacks is copied there from a backend holding it (`GET
 * /view`, then `POST /api/upload/image` under the same subfolder and name), and
 * the pool records that both hold it. Two writes needing one file on one
 * backend copy it once. A copy that fails moves the write to the router's
 * next backend; when none is left the write fails with `UploadNotCopied`. A
 * file no backend in the pool holds, or one the pool did not upload, is left
 * to ComfyUI. Outputs are not copied, since a backend's own outputs could
 * share their names: a write loading outputs the pool knows of is offered to
 * the router only among the backends holding all of them. The files are the
 * values of the workflow's node inputs (an editor workflow's widget values)
 * and of a template's params, read as ComfyUI reads a file name; a request
 * with more than 10,000 values copies nothing.
 *
 * When the router ranks by affinity (`ComfyRouter.layerConsistentHash`) and
 * the call carries no `x-comfy-affinity`, a `RunTemplate` is described on one
 * backend first, so it gets the key its model loaders make
 * (`PoolAffinity`), as `Run` gets one from its workflow.
 *
 * Under `storage: "local"`, `UploadMask` goes to the backend holding its
 * original. When the pool has no record of it, the backends are asked for it
 * (`GET /api/view`, which downloads it, stopping at the first that has it), and
 * the mask fails with that 404 when none has it: ComfyUI would answer 200 and
 * store nothing. A pool of one sends it straight to its backend.
 *
 * Every backend has assets of its own, whatever the pool's storage, and one
 * whose Assets API is off counts as having none. A call about one asset goes
 * to the backend with that id, found by asking them all. `ListAssets` merges
 * the first page of each, without a cursor, and asks for a backend past it.
 * `CreateAssetFromHash` runs on a backend that has the bytes, and
 * `UploadAsset` where the router sends it. An input either makes is copied to
 * the backend that runs a workflow loading it, as an uploaded image is.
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
      const handlers = makeHandlers(runtime.backends, runtime.directory, {
        storage: runtime.storage,
        userdataBackend: runtime.userdataBackend,
        router: runtime.router,
        breaker: runtime.breaker,
        hooks: runtime.hooks
      })
      return PooledRpcs.toLayer(PooledRpcs.of(handlers))
    })
  )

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
 * `NoAvailableBackend` → 503, `UploadNotCopied` → 502) into
 * `ComfyRequestError`.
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

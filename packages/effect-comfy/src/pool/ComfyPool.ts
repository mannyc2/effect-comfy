/**
 * In-process multi-backend RPC handlers and clients over `ComfyBackends` — no
 * HTTP server, WebSocket proxy, or bearer token required.
 *
 * - `layerHandlers` implements `PooledRpcs` (`ComfyRpcs` wrapped with
 *   `PoolRouting.Routing`).
 * - `layerClient` provides `PoolClient` in-process, preserving typed
 *   `PoolError`s (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`,
 *   `UploadNotCopied`) for `Effect.catchTag`.
 * - `layerRemote` / `layerRemoteHttp` provide the same `PoolClient` for the pool
 *   behind a `MultiHost` (`effect-comfy/host`).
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
 * The backends need not have the same models and node packs. One that refuses a
 * prompt for lacking what it names hands it on to the next. The pool does not
 * keep that in mind: tags (`PoolRouting.withTags`) spare it the refusal. When
 * none has it, the caller gets the refusal of the first.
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
import { Context, Effect, Layer, Schema, type Scope } from "effect"
import type { HttpClient } from "effect/http"
import { type Rpc, RpcClient, type RpcClientError, type RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import * as ComfyClient from "../ComfyClient.ts"
import { ComfyRpcs } from "../ComfyRpcs.ts"
import { whileOpen } from "../internal/clientClosed.ts"
import type { Client } from "../internal/erasedRpc.ts"
import * as InProcess from "../internal/inProcess.ts"
import {
  fromHostError,
  httpProtocolLayer,
  isHostError,
  mapFlatClientErrors,
  socketProtocolLayer
} from "../internal/remoteClient.ts"
import { ComfyBackends } from "./ComfyBackends.ts"
import { makeHandlers } from "./internal/dispatch.ts"
import { PooledHostRpcs } from "./internal/hostRpcs.ts"
import { type PoolDispatchConfig, resolvePoolRuntime } from "./internal/runtime.ts"
import { PoolError, toComfyRequestError } from "./PoolError.ts"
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
 * Routing, storage and userdata options for `ComfyPool` handler and client
 * layers.
 *
 * @since 0.0.3
 * @category models
 */
export interface Options<E = never, R = never> extends PoolDispatchConfig<E, R> {}

/**
 * Flat RPC client for `PooledRpcs`, of a pool in this process or behind a
 * `MultiHost`, keeping every `PoolError` (`UnknownBackend`,
 * `NoAvailableBackend`, `BackendRequired`, `UploadNotCopied`) typed directly in
 * each procedure's error channel for `Effect.catchTag`.
 *
 * @since 0.0.3
 * @category services
 */
export class PoolClient extends Context.Service<PoolClient, Client<RpcGroup.Rpcs<typeof PooledRpcs>>>()(
  "effect-comfy/pool/PoolClient"
) {}

const isPoolError = Schema.is(PoolError)

/**
 * Implements `PooledRpcs` against the provided `ComfyBackends` pool.
 *
 * It goes by the pool's own `PromptDirectory` and circuit breaker
 * (`ComfyBackends.PoolOptions`), and queues a prompt id through the pool's own
 * gate, so every client of one pool (`ComfyPool.layerClient`,
 * `ComfyPool.layerComfyClient`, `MultiHost.layer`, `ClusterControl.layer`)
 * sends a prompt id to one backend, once, whichever of them sends it.
 *
 * Writes invalidate `ComfyRpcs.ReactivityKeys` in the pool's `ComfyBackends.reactivity`.
 *
 * Dies with `ComfyConnection.InvalidOption` when `userdataBackend` names an
 * unregistered backend id.
 *
 * A write that runs a prompt (`QueuePrompt`, `Run`, `RunTemplate`) goes to the
 * first of: the backend `x-comfy-backend` names; under `storage: "local"`, the
 * backend holding the saved template it runs; else the backend its `router`
 * ranks first, failing over down its ranking. A backend chosen for its
 * template still goes past the router alone, which can refuse it
 * (`x-comfy-tags`, health, capabilities): a new prompt then fails with the
 * router's `NoAvailableBackend`, since no other backend has the template. A
 * prompt id the pool already placed goes back to its backend without asking.
 *
 * Under `storage: "local"`, the uploads a write loads go with it: before the
 * write is queued on a backend, each one that backend lacks is copied there
 * from a backend holding it (`GET /view`, then `POST /api/upload/image` under
 * the same subfolder and name), and the pool records that both hold it. It
 * replaces another file of that name only when the upload was sent with
 * `overwrite` (since 0.0.16), and fails otherwise. Two
 * writes needing one file on one backend copy it once. A copy that fails moves
 * the write to the router's next backend; when none is left the write fails
 * with `UploadNotCopied`. When the pool has no record of a file, as after it
 * started again, it asks each backend in use for the first bytes of it, which
 * has 5 seconds to answer. It fails with `BackendRequired` when they have
 * different ones, or one can't be read to compare. A file none of them has is
 * left to ComfyUI, and so is one of a write that names its backend: the others
 * are asked only when that one lacks it. An upload whose name is another file's
 * on any of them gets the start of the SHA-256 of its bytes in the name
 * (`photo-3fa9c1d27be04a65.png`), so use the name in the answer. Outputs are
 * not copied, since a backend's own outputs could share their names: a write
 * loading outputs the pool knows of is offered to the router only among the
 * backends holding all of them. The files are the values of the workflow's node
 * inputs (an editor workflow's widget values) and of a template's params, read
 * as ComfyUI reads a file name; a request with more than 10,000 values copies
 * nothing. A saved template that any backend may run (`userdataBackend:
 * "shared"`) is read first, since 0.0.16, for the files that it names, and its
 * values count too.
 *
 * When the router ranks by affinity (`ComfyRouter.consistentHash`) and
 * the call carries no `x-comfy-affinity`, a `RunTemplate` is described on one
 * backend first, so it gets the key its model loaders make
 * (`PoolAffinity`), as `Run` gets one from its workflow.
 *
 * Under `storage: "local"`, `UploadMask` goes to the backend holding its
 * original. When the pool has no record of it, the backends are asked for it in
 * the same way, and those that take longer are waited for while no other has
 * it. The mask fails with their 404 when none does: ComfyUI would answer 200
 * and store nothing. A pool of one sends it straight to its backend.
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
export const layerHandlers = <E = never, R = never>(
  options?: Options<E, R>
): Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof PooledRpcs>>, E, ComfyBackends | Exclude<R, Scope.Scope>> =>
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
export const layerClient = <E = never, R = never>(
  options?: Options<E, R>
): Layer.Layer<PoolClient, E, ComfyBackends | Exclude<R, Scope.Scope>> =>
  Layer.unwrap(
    Effect.map(ComfyBackends, (backends) =>
      Layer.effect(PoolClient, InProcess.makeClient(PooledRpcs)).pipe(
        Layer.provide([layerHandlers(options), PoolRouting.layerRouting({ hasBackend: (id) => backends.has(id) })])
      )
    )
  )

const makeRemoteLayer = <R>(protocol: Layer.Layer<RpcClient.Protocol, never, R>): Layer.Layer<PoolClient, never, R> =>
  Layer.effect(
    PoolClient,
    Effect.map(whileOpen(RpcClient.make(PooledHostRpcs, { flatten: true })), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof PooledHostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof PooledRpcs>
      >(client, (error) => (isHostError(error) ? fromHostError(error) : Effect.fail(error)))
    )
  ).pipe(Layer.provide(protocol))

/**
 * Provides the `PoolClient` of the pool behind a `MultiHost`, over its
 * WebSocket. It connects as `ComfyClient.layerRemote` does, and like it gives
 * what only a host fails with as a `ComfyRequestError`: `ErrorStatus` 401 for a
 * refused token, 429 for a rate-limited call, and `ComfyUnreachable`.
 *
 * @since 0.0.13
 * @category layers
 */
export const layerRemote = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<PoolClient, never, Socket.WebSocketConstructor> => makeRemoteLayer(socketProtocolLayer(options))

/**
 * `layerRemote`, for a `MultiHost` served with `protocol: "http"`.
 *
 * @since 0.0.13
 * @category layers
 */
export const layerRemoteHttp = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<PoolClient, never, HttpClient.HttpClient> => makeRemoteLayer(httpProtocolLayer(options))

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
      Effect.fail(isPoolError(error) ? toComfyRequestError(error) : error)
    )
  )
  // Fresh, so that a client of a second pool does not call the first one.
).pipe(Layer.fresh)

/**
 * Provides a location-transparent in-process `ComfyClient` backed by
 * `ComfyBackends`. Programs written against `ComfyClient` scale from one
 * server to a pool simply by swapping `ComfyClient.layer` for this layer.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerComfyClient = <E = never, R = never>(
  options?: Options<E, R>
): Layer.Layer<ComfyClient.ComfyClient, E, ComfyBackends | Exclude<R, Scope.Scope>> =>
  toComfyClient.pipe(Layer.provide(layerClient(options)))

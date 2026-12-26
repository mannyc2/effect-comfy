/**
 * Remote clients for `MultiHost` (plus in-process `ClusterControl` over
 * `ComfyBackends`).
 *
 * - `layerRemote` / `layerRemoteHttp` provide `ClusterClient`, keeping every
 *   pool and guard error (`UnknownBackend`, `NoAvailableBackend`,
 *   `BackendRequired`, `UploadNotCopied`, `RateLimited`, `Unauthorized`)
 *   typed directly in the error channel for `Effect.catchTag`.
 * - `layerComfyClient` / `layerComfyClientHttp` (and `toComfyClient`) adapt
 *   `ClusterClient` into a location-transparent `ComfyClient`, mapping pool
 *   and guard errors to `ComfyRequestError` (`ErrorStatus` 400 / 401 / 404 /
 *   429 / 502 / 503) so apps written against `ComfyClient` work unchanged across
 *   direct, single-host, in-process pooled, and remote multi-GPU deployments.
 * - `layerControl` / `layerControlRemote` / `layerControlRemoteHttp` provide
 *   `ClusterControl` for cluster observability and admin control-plane RPCs.
 *
 * For an in-process pooled `ComfyClient` or `PoolClient` without running a
 * host, see `ComfyPool` in `effect-comfy/pool`.
 *
 * @since 0.0.3
 */
import { Cause, Context, Effect, Layer, Match, Schema, Stream, String } from "effect"
import type { HttpClient } from "effect/http"
import { RpcClient, RpcClientError, type RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import * as ComfyClient from "../ComfyClient.ts"
import type { ComfyRpcs } from "../ComfyRpcs.ts"
import { type CallError, type Client, erase, flatClient } from "../internal/erasedRpc.ts"
import { whileOpen } from "../internal/clientClosed.ts"
import * as InProcess from "../internal/inProcess.ts"
import {
  httpProtocolLayer,
  mapFlatClientErrors,
  mapGuardError,
  mapRpcClientError,
  socketProtocolLayer
} from "../internal/remoteClient.ts"
import type { ComfyBackends } from "../pool/ComfyBackends.ts"
import { resolvePoolRuntime } from "../pool/internal/runtime.ts"
import { toComfyRequestError } from "../pool/PoolError.ts"
import { AllClusterRpcs, HostAllClusterRpcs } from "./ClusterRpcs.ts"
import { makeClusterHandlers } from "./internal/clusterHandlers.ts"
import { MultiHostRpcs } from "./MultiHost.ts"

/**
 * Flat RPC client for `MultiHostRpcs` exposing the full typed pool and guard
 * error union (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`,
 * `UploadNotCopied`, `RateLimited`, `Unauthorized`) directly in each
 * procedure's error channel.
 *
 * @since 0.0.3
 * @category services
 */
export class ClusterClient extends Context.Service<ClusterClient, Client<RpcGroup.Rpcs<typeof MultiHostRpcs>>>()(
  "effect-comfy/host/ClusterClient"
) {}

/**
 * Flat RPC client for `ClusterRpcs.HostAllClusterRpcs` (the 8 read-only
 * cluster observability procedures plus 3 admin control-plane procedures).
 *
 * A remote one fails with `RpcClientError` when the host cannot be reached or
 * its answer read, kept apart from the `ComfyRequestError` a procedure
 * declares for a backend's ComfyUI: `comfy backends` reports the host, not
 * ComfyUI, as unreachable. A bare status the host answered (401 for a refused
 * token, 403 for a refused `Origin` or a proxy's refusal, 413 for a body past
 * `maxBodySize`) is
 * kept on that error as `reason.cause`, an `HttpClientError.StatusCodeError`:
 * read it from `reason.cause.response.status`. Over the WebSocket the host
 * refuses before the upgrade, and the status is there only when an
 * `HttpClient` is provided as well (see `ComfyClient.layerRemote`). A host
 * without these procedures (a `ComfyHost`, or a `MultiHost` with `cluster` off)
 * is an `RpcClientError` too, with an `RpcClientDefect` that says so.
 *
 * @since 0.0.3
 * @category services
 */
export class ClusterControl extends Context.Service<
  ClusterControl,
  Client<RpcGroup.Rpcs<typeof HostAllClusterRpcs>, RpcClientError.RpcClientError>
>()("effect-comfy/host/ClusterControl") {}

type MultiHostDeclared = CallError<RpcGroup.Rpcs<typeof MultiHostRpcs>>
type RawMultiHostError = MultiHostDeclared | RpcClientError.RpcClientError
type ComfyDeclared = CallError<RpcGroup.Rpcs<typeof ComfyRpcs>>

const isRpcClientError = Schema.is(RpcClientError.RpcClientError)

const fromMultiHostTransport = (error: RawMultiHostError): Effect.Effect<never, MultiHostDeclared> =>
  isRpcClientError(error) ? mapRpcClientError(error) : Effect.fail(error)

const toComfyError = (error: MultiHostDeclared): Effect.Effect<never, ComfyDeclared> =>
  Match.value(error).pipe(
    Match.tags({
      Unauthorized: (err) => Effect.fail(mapGuardError(err)),
      RateLimited: (err) => Effect.fail(mapGuardError(err)),
      UnknownBackend: (err) => Effect.fail(toComfyRequestError(err)),
      BackendRequired: (err) => Effect.fail(toComfyRequestError(err)),
      NoAvailableBackend: (err) => Effect.fail(toComfyRequestError(err)),
      UploadNotCopied: (err) => Effect.fail(toComfyRequestError(err))
    }),
    Match.orElse((rest) => Effect.fail(rest))
  )

const makeClusterLayer = <R>(
  protocol: Layer.Layer<RpcClient.Protocol, never, R>
): Layer.Layer<ClusterClient, never, R> =>
  Layer.effect(
    ClusterClient,
    Effect.map(whileOpen(RpcClient.make(MultiHostRpcs, { flatten: true })), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof MultiHostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof MultiHostRpcs>
      >(client, (error) => fromMultiHostTransport(error))
    )
  ).pipe(Layer.provide(protocol))

// A host without the cluster procedures answers a call of one with a defect, as
// a server with a bug does.
const tellingNoCluster = <E>(cause: Cause.Cause<E>): Effect.Effect<never, E | RpcClientError.RpcClientError> => {
  const defect = Cause.squash(cause)
  return Cause.hasDies(cause) && String.includes(globalThis.String(defect), "Unknown request tag")
    ? Effect.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message:
              "The ComfyUI host has no cluster procedures: it serves a single ComfyUI (comfy serve without --backend), or was started with --no-cluster",
            cause: defect
          })
        })
      )
    : Effect.failCause(cause)
}

const makeControlLayer = <R>(
  protocol: Layer.Layer<RpcClient.Protocol, never, R>
): Layer.Layer<ClusterControl, never, R> =>
  Layer.effect(
    ClusterControl,
    Effect.map(whileOpen(RpcClient.make(HostAllClusterRpcs, { flatten: true })), (client) => {
      const call = erase(client)
      return flatClient<RpcGroup.Rpcs<typeof HostAllClusterRpcs>, RpcClientError.RpcClientError>(
        (tag, payload, options) => {
          const result = call(tag, payload, options)
          return Stream.isStream(result)
            ? Stream.catchCause(result, (cause) => Stream.fromEffect(tellingNoCluster(cause)))
            : Effect.catchCause(result, (cause) => tellingNoCluster(cause))
        }
      )
    })
  ).pipe(Layer.provide(protocol))

/**
 * Connects to a `MultiHost` over its WebSocket and exposes the full typed
 * `MultiHostRpcs` error union (`UnknownBackend`, `NoAvailableBackend`,
 * `BackendRequired`, `UploadNotCopied`, `RateLimited`, `Unauthorized`)
 * directly for
 * `Effect.catchTag`. Transport failures become `ComfyUnreachable`; protocol
 * defects remain defects. The host refuses the WebSocket of a caller without
 * the token before any call: provide an `HttpClient` as well to tell a refused
 * token (`ErrorStatus` 401) from an unreachable host (`ComfyUnreachable`), as
 * `ComfyClient.layerRemote` explains. Without one, both are
 * `ComfyUnreachable`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRemote = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ClusterClient, never, Socket.WebSocketConstructor> => makeClusterLayer(socketProtocolLayer(options))

/**
 * Connects to a `MultiHost` served with `protocol: "http"` and exposes the
 * full typed `MultiHostRpcs` error union (`UnknownBackend`, `NoAvailableBackend`,
 * `BackendRequired`, `UploadNotCopied`, `RateLimited`, `Unauthorized`). A call the host answers
 * with a bare status (401 before a large body is read, 413 past `maxBodySize`)
 * fails with `ComfyRequestError`'s `ErrorStatus` and that status.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRemoteHttp = (
  options: ComfyClient.RemoteHttpOptions
): Layer.Layer<ClusterClient, never, HttpClient.HttpClient> => makeClusterLayer(httpProtocolLayer(options))

/**
 * Adapts a `ClusterClient` into a location-transparent `ComfyClient`,
 * translating multi-host errors (`UnknownBackend` → 404, `BackendRequired` →
 * 400, `NoAvailableBackend` → 503, `UploadNotCopied` → 502, `RateLimited` →
 * 429, `Unauthorized` → 401)
 * into `ComfyRequestError` at the client boundary.
 *
 * @since 0.0.3
 * @category layers
 */
export const toComfyClient: Layer.Layer<ComfyClient.ComfyClient, never, ClusterClient> = Layer.effect(
  ComfyClient.ComfyClient,
  Effect.map(ClusterClient, (client) =>
    mapFlatClientErrors<RpcGroup.Rpcs<typeof MultiHostRpcs>, never, RpcGroup.Rpcs<typeof ComfyRpcs>>(client, (error) =>
      toComfyError(error)
    )
  )
)

/**
 * Location-transparent `ComfyClient` talking to a `MultiHost` (or single-server
 * `ComfyHost`) over its WebSocket. Translates host and pool errors into
 * `ComfyRequestError` so existing `ComfyClient` consumers work unchanged across
 * direct, single-host, and multi-GPU deployments.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerComfyClient = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ComfyClient.ComfyClient, never, Socket.WebSocketConstructor> =>
  toComfyClient.pipe(Layer.provide(layerRemote(options)))

/**
 * Location-transparent `ComfyClient` talking to a `MultiHost` (or single-server
 * `ComfyHost`) served with `protocol: "http"` over an `HttpClient`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerComfyClientHttp = (
  options: ComfyClient.RemoteHttpOptions
): Layer.Layer<ComfyClient.ComfyClient, never, HttpClient.HttpClient> =>
  toComfyClient.pipe(Layer.provide(layerRemoteHttp(options)))

/**
 * Connects to a `MultiHost`'s `/rpc` endpoint and provides `ClusterControl` for
 * cluster observability (`ListBackends`, `WatchBackends`, `GetClusterQueue`,
 * `LocatePrompt`, `GetClusterSystemStats`, `ClusterEvents`) and admin
 * operations (`DrainBackend`, `UndrainBackend`, `ResetCircuit`). A host that
 * cannot be reached fails a call with `RpcClientError`. Provide an
 * `HttpClient` as well to tell a refused token from an unreachable host (see
 * `ClusterControl`).
 *
 * Pass the admin token in `options.token` when calling admin procedures against
 * a host that has a separate `adminToken`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerControlRemote = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ClusterControl, never, Socket.WebSocketConstructor> => makeControlLayer(socketProtocolLayer(options))

/**
 * Connects to a `MultiHost` served with `protocol: "http"` and provides
 * `ClusterControl` over an `HttpClient`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerControlRemoteHttp = (
  options: ComfyClient.RemoteHttpOptions
): Layer.Layer<ClusterControl, never, HttpClient.HttpClient> => makeControlLayer(httpProtocolLayer(options))

/**
 * In-process `ClusterControl` wired directly to `ComfyBackends` (plus an
 * optional `PromptDirectory`) with no network hop or bearer token.
 * Without a `PromptDirectory` it reads the one `ComfyBackends` holds, where
 * the pool's other clients (`ComfyPool.layerClient`, `MultiHost.layer`)
 * record prompts too.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerControl: Layer.Layer<ClusterControl, never, ComfyBackends> = Layer.unwrap(
  Effect.map(resolvePoolRuntime(), ({ backends, breaker, directory }) =>
    Layer.effect(
      ClusterControl,
      Effect.map(InProcess.makeClient(AllClusterRpcs), (client) =>
        mapFlatClientErrors<
          RpcGroup.Rpcs<typeof AllClusterRpcs>,
          never,
          RpcGroup.Rpcs<typeof HostAllClusterRpcs>,
          RpcClientError.RpcClientError
        >(client, (error) => Effect.fail(error))
      )
    ).pipe(Layer.provide(AllClusterRpcs.toLayer(AllClusterRpcs.of(makeClusterHandlers(backends, directory, breaker)))))
  )
)

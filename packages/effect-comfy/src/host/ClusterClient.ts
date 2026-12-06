/**
 * Remote clients for `MultiHost`.
 *
 * Two layers cover both audiences cleanly without squashing rich errors on the
 * wire:
 *
 * - `layerRemote` provides `ClusterClient`, keeping every host error
 *   (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`, `RateLimited`,
 *   `Unauthorized`) typed directly in the error channel so callers handle them
 *   with `Effect.catchTag`.
 * - `layerComfyClient` (and `toComfyClient`) adapts `ClusterClient` into a
 *   location-transparent `ComfyClient`, mapping host errors to
 *   `ComfyRequestError` (`ErrorStatus` 400 / 401 / 404 / 429 / 503) at the
 *   client boundary so apps written against `ComfyClient` run unchanged across
 *   direct, single-host, and multi-GPU deployments.
 * - `layerControlRemote` provides `ClusterControl` for cluster observability
 *   and admin control-plane RPCs (`ClusterRpcs.HostAllClusterRpcs`).
 *
 * @since 0.0.3
 */
import { Context, Effect, Layer, Match, Schema } from "effect"
import type { HttpClient } from "effect/http"
import { type Rpc, RpcClient, RpcClientError, type RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import * as ComfyClient from "../ComfyClient.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import type { ComfyRpcs } from "../ComfyRpcs.ts"
import { errorStatus } from "../internal/http.ts"
import {
  httpProtocolLayer,
  mapFlatClientErrors,
  mapRpcClientError,
  socketProtocolLayer
} from "../internal/remoteClient.ts"
import { HostAllClusterRpcs } from "./ClusterRpcs.ts"
import { MultiHostRpcs } from "./MultiHost.ts"

/**
 * Flat RPC client for `MultiHostRpcs` exposing the full typed host error union
 * (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`, `RateLimited`,
 * `Unauthorized`) directly in each procedure's error channel.
 *
 * @since 0.0.3
 * @category services
 */
export class ClusterClient extends Context.Service<
  ClusterClient,
  RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof MultiHostRpcs>>
>()("effect-comfy/host/ClusterClient") {}

/**
 * Flat RPC client for `ClusterRpcs.HostAllClusterRpcs` (the 8 read-only
 * cluster observability procedures plus 3 admin control-plane procedures).
 *
 * @since 0.0.3
 * @category services
 */
export class ClusterControl extends Context.Service<
  ClusterControl,
  RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof HostAllClusterRpcs>, ComfyRequestError>
>()("effect-comfy/host/ClusterControl") {}

type MultiHostDeclared = Rpc.Error<RpcGroup.Rpcs<typeof MultiHostRpcs>>
type RawMultiHostError = MultiHostDeclared | RpcClientError.RpcClientError
type ClusterControlDeclared = Rpc.Error<RpcGroup.Rpcs<typeof HostAllClusterRpcs>> | ComfyRequestError
type RawClusterControlError = Rpc.Error<RpcGroup.Rpcs<typeof HostAllClusterRpcs>> | RpcClientError.RpcClientError
type ComfyDeclared = Rpc.Error<RpcGroup.Rpcs<typeof ComfyRpcs>>

const isRpcClientError = Schema.is(RpcClientError.RpcClientError)

const fromMultiHostTransport = (error: RawMultiHostError): Effect.Effect<never, MultiHostDeclared> =>
  isRpcClientError(error) ? mapRpcClientError(error) : Effect.fail(error)

const fromClusterControlTransport = (error: RawClusterControlError): Effect.Effect<never, ClusterControlDeclared> =>
  isRpcClientError(error) ? mapRpcClientError(error) : Effect.fail(error)

const toComfyError = (error: MultiHostDeclared): Effect.Effect<never, ComfyDeclared> =>
  Match.value(error).pipe(
    Match.tags({
      Unauthorized: () => Effect.fail(errorStatus(401, "The ComfyUI host refused the token")),
      UnknownBackend: (err) => Effect.fail(errorStatus(404, err.message)),
      BackendRequired: (err) => Effect.fail(errorStatus(400, err.message)),
      NoAvailableBackend: (err) => Effect.fail(errorStatus(503, err.message)),
      RateLimited: (err) => Effect.fail(errorStatus(429, err.message))
    }),
    Match.orElse((rest) => Effect.fail(rest))
  )

/**
 * Connects to a `MultiHost` over its WebSocket and exposes the full typed
 * `MultiHostRpcs` error union (`UnknownBackend`, `NoAvailableBackend`,
 * `BackendRequired`, `RateLimited`, `Unauthorized`) directly for
 * `Effect.catchTag`. Transport failures become `ComfyUnreachable`; protocol
 * defects remain defects.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRemote = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ClusterClient, never, Socket.WebSocketConstructor> =>
  Layer.effect(
    ClusterClient,
    Effect.map(RpcClient.make(MultiHostRpcs, { flatten: true }), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof MultiHostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof MultiHostRpcs>
      >(client, (error) => fromMultiHostTransport(error))
    )
  ).pipe(Layer.provide(socketProtocolLayer(options)))

/**
 * Adapts a `ClusterClient` into a location-transparent `ComfyClient`,
 * translating multi-host errors (`UnknownBackend` → 404, `BackendRequired` →
 * 400, `NoAvailableBackend` → 503, `RateLimited` → 429, `Unauthorized` → 401)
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
 * Location-transparent `ComfyClient` talking to a `MultiHost` over its
 * WebSocket. Translates multi-host errors into `ComfyRequestError` so existing
 * `ComfyClient` consumers work unchanged across direct, single-host, and
 * multi-GPU deployments.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerComfyClient = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ComfyClient.ComfyClient, never, Socket.WebSocketConstructor> =>
  toComfyClient.pipe(Layer.provide(layerRemote(options)))

/**
 * Connects to a `MultiHost`'s `/rpc` endpoint and provides `ClusterControl` for
 * cluster observability (`ListBackends`, `WatchBackends`, `GetClusterQueue`,
 * `LocatePrompt`, `GetClusterSystemStats`, `ClusterEvents`) and admin
 * operations (`DrainBackend`, `UndrainBackend`, `ResetCircuit`).
 *
 * Pass the admin token in `options.token` when calling admin procedures against
 * a host configured with a separate `cluster.adminToken` (the admin token is
 * accepted for both read telemetry and admin mutations).
 *
 * @since 0.0.3
 * @category layers
 */
export const layerControlRemote = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ClusterControl, never, Socket.WebSocketConstructor> =>
  Layer.effect(
    ClusterControl,
    Effect.map(RpcClient.make(HostAllClusterRpcs, { flatten: true }), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof HostAllClusterRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof HostAllClusterRpcs>,
        ComfyRequestError
      >(client, (error) => fromClusterControlTransport(error))
    )
  ).pipe(Layer.provide(socketProtocolLayer(options)))

/**
 * Connects to a `MultiHost` served with `protocol: "http"` and exposes the
 * full typed `MultiHostRpcs` error union (`UnknownBackend`, `NoAvailableBackend`,
 * `BackendRequired`, `RateLimited`, `Unauthorized`).
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRemoteHttp = (
  options: ComfyClient.RemoteHttpOptions
): Layer.Layer<ClusterClient, never, HttpClient.HttpClient> =>
  Layer.effect(
    ClusterClient,
    Effect.map(RpcClient.make(MultiHostRpcs, { flatten: true }), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof MultiHostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof MultiHostRpcs>
      >(client, (error) => fromMultiHostTransport(error))
    )
  ).pipe(Layer.provide(httpProtocolLayer(options)))

/**
 * Location-transparent `ComfyClient` talking to a `MultiHost` served with
 * `protocol: "http"` over an `HttpClient`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerComfyClientHttp = (
  options: ComfyClient.RemoteHttpOptions
): Layer.Layer<ComfyClient.ComfyClient, never, HttpClient.HttpClient> =>
  toComfyClient.pipe(Layer.provide(layerRemoteHttp(options)))

/**
 * Connects to a `MultiHost` served with `protocol: "http"` and provides
 * `ClusterControl` over an `HttpClient`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerControlRemoteHttp = (
  options: ComfyClient.RemoteHttpOptions
): Layer.Layer<ClusterControl, never, HttpClient.HttpClient> =>
  Layer.effect(
    ClusterControl,
    Effect.map(RpcClient.make(HostAllClusterRpcs, { flatten: true }), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof HostAllClusterRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof HostAllClusterRpcs>,
        ComfyRequestError
      >(client, (error) => fromClusterControlTransport(error))
    )
  ).pipe(Layer.provide(httpProtocolLayer(options)))

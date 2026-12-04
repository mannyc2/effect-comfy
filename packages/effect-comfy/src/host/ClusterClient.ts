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
 *
 * @since 0.0.3
 */
import { Context, Effect, Layer, Redacted, Schema } from "effect"
import { type Rpc, RpcClient, RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import * as ComfyClient from "../ComfyClient.ts"
import type { ComfyRpcs } from "../ComfyRpcs.ts"
import { errorStatus } from "../internal/http.ts"
import { mapFlatClientErrors, mapRpcClientError } from "../internal/remoteClient.ts"
import { Unauthorized } from "../RpcGuards.ts"
import { BackendRequired, NoAvailableBackend, RateLimited, UnknownBackend } from "./HostError.ts"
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

type MultiHostDeclared = Rpc.Error<RpcGroup.Rpcs<typeof MultiHostRpcs>>
type RawMultiHostError = MultiHostDeclared | RpcClientError.RpcClientError
type ComfyDeclared = Rpc.Error<RpcGroup.Rpcs<typeof ComfyRpcs>>

const isRpcClientError = Schema.is(RpcClientError.RpcClientError)
const isUnauthorized = Schema.is(Unauthorized)
const isUnknownBackend = Schema.is(UnknownBackend)
const isBackendRequired = Schema.is(BackendRequired)
const isNoAvailableBackend = Schema.is(NoAvailableBackend)
const isRateLimited = Schema.is(RateLimited)

const fromMultiHostTransport = (error: RawMultiHostError): Effect.Effect<never, MultiHostDeclared> =>
  isRpcClientError(error) ? mapRpcClientError(error) : Effect.fail(error)

const toComfyError = (error: MultiHostDeclared): Effect.Effect<never, ComfyDeclared> => {
  if (isUnauthorized(error)) {
    return Effect.fail(errorStatus(401, "The ComfyUI host refused the token"))
  }
  if (isUnknownBackend(error)) {
    return Effect.fail(errorStatus(404, error.message))
  }
  if (isBackendRequired(error)) {
    return Effect.fail(errorStatus(400, error.message))
  }
  if (isNoAvailableBackend(error)) {
    return Effect.fail(errorStatus(503, error.message))
  }
  if (isRateLimited(error)) {
    return Effect.fail(errorStatus(429, error.message))
  }
  return Effect.fail(error)
}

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
  ).pipe(
    Layer.provide(RpcClient.layerProtocolSocket()),
    Layer.provide([
      Socket.layerWebSocket(options.url, {
        headers: options.token === undefined ? undefined : { authorization: `Bearer ${Redacted.value(options.token)}` }
      }),
      options.serialization ?? RpcSerialization.layerJson
    ])
  )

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

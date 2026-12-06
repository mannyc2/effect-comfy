/**
 * Shared transport and error-mapping helpers for flat RPC clients
 * (`ComfyClient.layerRemote` and `effect-comfy/host`'s `ClusterClient`).
 */
import { Effect, Layer, Predicate, Record, Redacted, Stream } from "effect"
import { Headers, HttpClient, HttpClientRequest } from "effect/http"
import { type Rpc, RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import type { ComfyRequestError } from "../ComfyError.ts"
import { unreachable } from "./http.ts"

/** WebSocket transport options shared by remote RPC client layers. */
export interface SocketProtocolOptions {
  readonly url: string
  readonly token?: Redacted.Redacted | undefined
  readonly headers?: Headers.Input | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

/** HTTP transport options shared by remote HTTP RPC client layers. */
export interface HttpProtocolOptions {
  readonly url: string
  readonly token?: Redacted.Redacted | undefined
  readonly headers?: Headers.Input | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

const mergedHeaders = (headers: Headers.Input | undefined, token: Redacted.Redacted | undefined): Headers.Headers => {
  const base = headers === undefined ? Headers.empty : Headers.fromInput(headers)
  return token === undefined ? base : Headers.set(base, "authorization", `Bearer ${Redacted.value(token)}`)
}

/** Builds an `RpcClient.Protocol` layer over an authenticated WebSocket. */
export const socketProtocolLayer = (
  options: SocketProtocolOptions
): Layer.Layer<RpcClient.Protocol, never, Socket.WebSocketConstructor> => {
  const headers = mergedHeaders(options.headers, options.token)
  return RpcClient.layerProtocolSocket().pipe(
    Layer.provide([
      Socket.layerWebSocket(options.url, Record.isEmptyReadonlyRecord(headers) ? undefined : { headers }),
      options.serialization ?? RpcSerialization.layerJson
    ])
  )
}

/** Builds an `RpcClient.Protocol` layer over authenticated HTTP (NDJSON streaming by default). */
export const httpProtocolLayer = (
  options: HttpProtocolOptions
): Layer.Layer<RpcClient.Protocol, never, HttpClient.HttpClient> => {
  const headers = mergedHeaders(options.headers, options.token)
  const hasHeaders = !Record.isEmptyReadonlyRecord(headers)
  return RpcClient.layerProtocolHttp({
    url: options.url,
    ...(hasHeaders
      ? {
          transformClient: (client) =>
            HttpClient.mapRequest(client, (request) => HttpClientRequest.setHeaders(request, headers))
        }
      : {})
  }).pipe(Layer.provide(options.serialization ?? RpcSerialization.layerNdjson))
}

/** Maps an `RpcClientError` to `ComfyUnreachable`, dying on a protocol defect. */
export const mapRpcClientError = (error: RpcClientError.RpcClientError): Effect.Effect<never, ComfyRequestError> =>
  Predicate.isTagged(error.reason, "RpcClientDefect") ? Effect.die(error) : Effect.fail(unreachable())

type FlatCall<E> = (
  tag: string,
  payload: unknown,
  options?: { readonly asQueue?: boolean | undefined; readonly streamBufferSize?: number | undefined }
) => Stream.Stream<unknown, E> | Effect.Effect<unknown, E>

/**
 * Wraps a flat `RpcClient` so every unary effect, stream, and queue-backed
 * stream passes its failures through `mapError`.
 */
export const mapFlatClientErrors = <Rpcs extends Rpc.Any, EIn, TargetRpcs extends Rpc.Any, EOut = never>(
  client: RpcClient.RpcClient.Flat<Rpcs, EIn>,
  mapError: (error: Rpc.Error<Rpcs> | EIn) => Effect.Effect<never, Rpc.Error<TargetRpcs> | EOut>
): RpcClient.RpcClient.Flat<TargetRpcs, EOut> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the flat client is called with tags and payloads of the same group
  const call = client as unknown as FlatCall<Rpc.Error<Rpcs> | EIn>
  const mapStream = (
    stream: Stream.Stream<unknown, Rpc.Error<Rpcs> | EIn>
  ): Stream.Stream<unknown, Rpc.Error<TargetRpcs> | EOut> =>
    stream.pipe(Stream.catch((error) => Stream.fromEffect(mapError(error))))
  const wrapped = (...[tag, payload, options]: Parameters<FlatCall<Rpc.Error<Rpcs> | EIn>>) => {
    const result = call(tag, payload, options?.asQueue === true ? { ...options, asQueue: false } : options)
    if (!Stream.isStream(result)) {
      return result.pipe(Effect.catch((error) => mapError(error)))
    }
    const stream = mapStream(result)
    // 16 is RpcClient's own default buffer for a stream.
    return options?.asQueue === true ? Stream.toQueue(stream, { capacity: options.streamBufferSize ?? 16 }) : stream
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every procedure declares the target error channel; the rest of the result is the underlying client's own
  return wrapped as unknown as RpcClient.RpcClient.Flat<TargetRpcs, EOut>
}

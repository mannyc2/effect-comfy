/**
 * Shared transport and error-mapping helpers for flat RPC clients
 * (`ComfyClient.layerRemote` and `effect-comfy/host`'s `ClusterClient`).
 */
import { Effect, Layer, Predicate, Record, Redacted, Stream } from "effect"
import { Headers, HttpClient, HttpClientRequest } from "effect/http"
import { type Rpc, RpcClient, type RpcClientError, type RpcSchema, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import type { ComfyRequestError } from "../ComfyError.ts"
import { type CallOptions, erase } from "./erasedRpc.ts"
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

// Whether a call made with `Out`'s payload can be sent to `In` and `In`'s result
// read as `Out`'s: both unary or both streams, and the success fits. The
// results are `true` or `false`, never `never`: a `never` would vanish from the
// union below and let a mismatch through.
type Forwards<In, Out> = [Rpc.PayloadConstructor<Out>] extends [Rpc.PayloadConstructor<In>]
  ? [Rpc.SuccessSchema<In>] extends [RpcSchema.Stream<infer AIn, infer _EIn>]
    ? [Rpc.SuccessSchema<Out>] extends [RpcSchema.Stream<infer AOut, infer _EOut>]
      ? [AIn["Type"]] extends [AOut["Type"]]
        ? true
        : false
      : false
    : [Rpc.SuccessSchema<Out>] extends [RpcSchema.Stream<infer _AOut, infer _EOut>]
      ? false
      : [Rpc.Success<In>] extends [Rpc.Success<Out>]
        ? true
        : false
  : false

/**
 * `TargetRpcs` when every target procedure exists in `Rpcs` and forwards to it,
 * otherwise `never`, which makes the wrapped client unusable where a client of
 * `TargetRpcs` is expected.
 */
export type CompatibleProcedures<Rpcs extends Rpc.Any, TargetRpcs extends Rpc.Any> = [TargetRpcs["_tag"]] extends [
  Rpcs["_tag"]
]
  ? false extends {
      readonly [Tag in TargetRpcs["_tag"]]: Forwards<Rpc.ExtractTag<Rpcs, Tag>, Rpc.ExtractTag<TargetRpcs, Tag>>
    }[TargetRpcs["_tag"]]
    ? never
    : TargetRpcs
  : never

/**
 * Wraps a flat `RpcClient` so every unary effect, stream, and queue-backed
 * stream passes its failures through `mapError`.
 */
export const mapFlatClientErrors = <Rpcs extends Rpc.Any, EIn, TargetRpcs extends Rpc.Any, EOut = never>(
  client: RpcClient.RpcClient.Flat<Rpcs, EIn>,
  mapError: (
    error: Rpc.ErrorExit<Rpcs> | EIn
  ) => Effect.Effect<never, Rpc.ErrorExit<CompatibleProcedures<Rpcs, TargetRpcs>> | EOut>
): RpcClient.RpcClient.Flat<CompatibleProcedures<Rpcs, TargetRpcs>, EOut> => {
  const call = erase(client)
  const mapStream = (
    stream: Stream.Stream<unknown, Rpc.ErrorExit<Rpcs> | EIn>
  ): Stream.Stream<unknown, Rpc.ErrorExit<CompatibleProcedures<Rpcs, TargetRpcs>> | EOut> =>
    stream.pipe(Stream.catch((error) => Stream.fromEffect(mapError(error))))
  const wrapped = (tag: string, payload: unknown, options?: CallOptions) => {
    const result = call(tag, payload, options?.asQueue === true ? { ...options, asQueue: false } : options)
    if (!Stream.isStream(result)) {
      return result.pipe(Effect.catch((error) => mapError(error)))
    }
    const stream = mapStream(result)
    // 16 is RpcClient's own default buffer for a stream.
    return options?.asQueue === true ? Stream.toQueue(stream, { capacity: options.streamBufferSize ?? 16 }) : stream
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every procedure declares the target error channel; the rest of the result is the underlying client's own
  return wrapped as unknown as RpcClient.RpcClient.Flat<CompatibleProcedures<Rpcs, TargetRpcs>, EOut>
}

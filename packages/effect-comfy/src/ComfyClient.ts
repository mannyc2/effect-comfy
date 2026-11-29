/**
 * A typed client for every ComfyUI operation in `ComfyRpcs`.
 *
 * ```ts
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   yield* comfy("Run", { workflow }).pipe(Stream.runForEach(Console.log))
 * })
 * ```
 *
 * The layer picks where the calls go:
 *
 * - `layer` talks to ComfyUI directly, in this process.
 * - `layerRemote` talks to a `ComfyHost` over a WebSocket.
 *
 * Either way the client is the same function, so code written against it
 * does not change when ComfyUI moves behind a host.
 *
 * @since 0.0.0
 */
import { Context, Layer, Redacted } from "effect"
import type { HttpClient } from "effect/http"
import { RpcClient, type RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import * as ComfyConnection from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { HostRpcs } from "./ComfyHost.ts"
import * as InProcess from "./internal/inProcess.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"

/**
 * @since 0.0.0
 * @category services
 */
export class ComfyClient extends Context.Service<
  ComfyClient,
  RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof HostRpcs>, RpcClientError.RpcClientError>
>()("effect-comfy/ComfyClient") {}

/**
 * Calls ComfyUI in this process through the provided `ComfyConnection`. Use it
 * to share one connection (one WebSocket, one client id) between the client
 * and other users of the connection, such as a `ComfyHost`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerFromConnection: Layer.Layer<ComfyClient, never, ComfyConnection.ComfyConnection> = Layer.effect(
  ComfyClient,
  InProcess.makeClient(ComfyRpcs)
).pipe(Layer.provide(ComfyHandlers.layer))

/**
 * Calls ComfyUI directly, over a connection of its own. Needs an `HttpClient`
 * and a `Socket.WebSocketConstructor` from the platform.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (
  options: ComfyConnection.Options
): Layer.Layer<ComfyClient, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  // Fresh, so a client built with other options in the same program does not
  // reuse the handlers memoized for the first one, and with them its server.
  Layer.fresh(layerFromConnection).pipe(Layer.provide(ComfyConnection.layer(options)))

/**
 * @since 0.0.0
 * @category models
 */
export interface RemoteOptions {
  /** The host's RPC WebSocket, such as `ws://127.0.0.1:8189/rpc`. */
  readonly url: string
  /**
   * The host's bearer token. It is sent as a header on the WebSocket
   * handshake, which needs a Node or Bun `WebSocketConstructor`; browsers
   * cannot set it.
   */
  readonly token?: Redacted.Redacted | undefined
}

/**
 * Calls a `ComfyHost` over its WebSocket, reconnecting when it drops.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerRemote = (options: RemoteOptions): Layer.Layer<ComfyClient, never, Socket.WebSocketConstructor> =>
  Layer.effect(ComfyClient, RpcClient.make(HostRpcs, { flatten: true })).pipe(
    Layer.provide(RpcClient.layerProtocolSocket({ retryTransientErrors: true })),
    Layer.provide([
      Socket.layerWebSocket(options.url, {
        headers: options.token === undefined ? undefined : { authorization: `Bearer ${Redacted.value(options.token)}` }
      }),
      RpcSerialization.layerJson
    ])
  )

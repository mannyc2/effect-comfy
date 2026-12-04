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
 * Either way the client is the same function, failing only with each
 * procedure's declared errors, so code written against it does not change
 * when ComfyUI moves behind a host. What only a host adds is reported as a
 * `ComfyRequestError` every procedure declares: a host that cannot be
 * reached is `ComfyUnreachable`, and a refused token an `ErrorStatus` 401.
 *
 * The client is a flat client for `ComfyRpcs`, so it also drives the CLI and
 * MCP adapters:
 *
 * ```ts
 * RpcCli.subcommands(ComfyRpcs.ComfyRpcs, { client: Effect.service(ComfyClient.ComfyClient), expose: ["GetQueue", "Run"] })
 * RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client: Effect.service(ComfyClient.ComfyClient), expose: ["Run"] })
 * ```
 *
 * @since 0.0.0
 */
import { Context, Effect, Layer, Predicate, Redacted, Schema, Stream } from "effect"
import type { HttpClient } from "effect/http"
import { type Rpc, RpcClient, RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import * as ComfyConnection from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { HostRpcs } from "./ComfyHost.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import { errorStatus, unreachable } from "./internal/http.ts"
import * as InProcess from "./internal/inProcess.ts"
import { Unauthorized } from "./RpcGuards.ts"

/**
 * One function for every procedure in `ComfyRpcs`, called by name:
 * `comfy("ListModels", { folder: "checkpoints" })`. A streaming procedure,
 * such as `Run`, gives a `Stream`, and the others an `Effect`. The layer that
 * provides it decides only where the calls go: with any layer, a call fails
 * only with its procedure's declared errors.
 *
 * **Example** (Listing a ComfyUI's checkpoints, here the fake one's)
 *
 * ```ts import.meta.vitest
 * import { NodeHttpServer } from "@effect/platform-node"
 * import { Effect, Layer } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const models = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return yield* comfy("ListModels", { folder: "checkpoints" })
 * })
 *
 * // For a real ComfyUI: ComfyClient.layer({ baseUrl }), with an HttpClient and a WebSocketConstructor.
 * const Fake = ComfyClient.layerFromConnection.pipe(
 *   Layer.provide(FakeComfy.layer),
 *   Layer.provide(NodeHttpServer.layerTest)
 * )
 *
 * await Effect.runPromise(Effect.provide(models, Fake)) // => ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
 * ```
 *
 * @since 0.0.0
 * @category services
 */
export class ComfyClient extends Context.Service<
  ComfyClient,
  RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof ComfyRpcs>>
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
  /**
   * RPC serialization layer matching the host's `ComfyHost.Options.serialization`.
   * Defaults to `RpcSerialization.layerJson`; pass `RpcSerialization.layerSchemaBinary()`
   * to avoid base64 encoding binary payloads.
   *
   * @since 0.0.3
   */
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

type Declared = Rpc.Error<RpcGroup.Rpcs<typeof ComfyRpcs>>

type HostError = Declared | Unauthorized | RpcClientError.RpcClientError

const isUnauthorized = Schema.is(Unauthorized)
const isRpcClientError = Schema.is(RpcClientError.RpcClientError)

// What only a host fails with, as the `ComfyRequestError` every procedure
// declares. A protocol defect is a bug on one side or the other.
const fromHost = (error: HostError): Effect.Effect<never, Declared> => {
  if (isUnauthorized(error)) {
    return Effect.fail(errorStatus(401, "The ComfyUI host refused the token"))
  }
  if (isRpcClientError(error)) {
    return Predicate.isTagged(error.reason, "RpcClientDefect") ? Effect.die(error) : Effect.fail(unreachable())
  }
  return Effect.fail(error)
}

// A host client's call, typed loosely enough to wrap every procedure.
type HostCall = (
  tag: string,
  payload: unknown,
  options?: { readonly asQueue?: boolean | undefined; readonly streamBufferSize?: number | undefined }
) => Stream.Stream<unknown, HostError> | Effect.Effect<unknown, HostError>

const fromHostStream = (stream: Stream.Stream<unknown, HostError>): Stream.Stream<unknown, Declared> =>
  stream.pipe(Stream.catch((error) => Stream.fromEffect(fromHost(error))))

// The host's client as a client for `ComfyRpcs`: a stream is read here and
// handed over as a queue when asked, so its errors are mapped too.
const asComfyClient = (call: HostCall): ComfyClient["Service"] => {
  const wrapped = (...[tag, payload, options]: Parameters<HostCall>) => {
    const result = call(tag, payload, options?.asQueue === true ? { ...options, asQueue: false } : options)
    if (!Stream.isStream(result)) {
      return result.pipe(Effect.catch((error) => fromHost(error)))
    }
    const stream = fromHostStream(result)
    // 16 is RpcClient's own default buffer for a stream.
    return options?.asQueue === true ? Stream.toQueue(stream, { capacity: options.streamBufferSize ?? 16 }) : stream
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every procedure declares ComfyRequestError, which is all fromHost adds; the rest of the result is the host client's own
  return wrapped as unknown as ComfyClient["Service"]
}

/**
 * Calls a `ComfyHost` over its WebSocket. A call made while the host cannot
 * be reached fails with `ComfyUnreachable` at once, and the client keeps
 * reconnecting for the calls after it. Provide `RpcClient.ConnectionHooks` to
 * run effects as that socket connects and disconnects; the host's own
 * connection to ComfyUI is the host's to observe (`ComfyConnection.state`).
 *
 * @since 0.0.0
 * @category layers
 */
export const layerRemote = (options: RemoteOptions): Layer.Layer<ComfyClient, never, Socket.WebSocketConstructor> =>
  Layer.effect(
    ComfyClient,
    Effect.map(RpcClient.make(HostRpcs, { flatten: true }), (client) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the flat client is called with tags and payloads of the same group
      asComfyClient(client as unknown as HostCall)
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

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
import { Array, Context, Effect, Function, Layer, type Redacted, Schema, Stream } from "effect"
import { Headers, type HttpClient } from "effect/http"
import { type Rpc, RpcClient, RpcClientError, type RpcGroup, type RpcSerialization } from "effect/rpc"
import type { Socket } from "effect/socket"
import * as ComfyConnection from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { HostRpcs } from "./ComfyHost.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import { errorStatus } from "./internal/http.ts"
import * as InProcess from "./internal/inProcess.ts"
import {
  httpProtocolLayer,
  mapFlatClientErrors,
  mapRpcClientError,
  socketProtocolLayer
} from "./internal/remoteClient.ts"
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
   * The host's bearer token. Sent as `authorization: Bearer <token>` on the
   * WebSocket handshake (Node or Bun `WebSocketConstructor`). Omit in browsers
   * that authenticate via the host's `HttpOnly` cookie (`comfy_host_token`).
   */
  readonly token?: Redacted.Redacted | undefined
  /**
   * Extra HTTP headers sent on the WebSocket upgrade handshake (e.g. reverse
   * proxy headers or cookies in Node/Bun). Omit in browsers.
   *
   * @since 0.0.3
   */
  readonly headers?: Headers.Input | undefined
  /**
   * RPC serialization layer matching the host's `ComfyHost.Options.serialization`.
   * Defaults to `RpcSerialization.layerJson`; pass `RpcSerialization.layerSchemaBinary()`
   * to avoid base64 encoding binary payloads.
   *
   * @since 0.0.3
   */
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

/**
 * Options for connecting to a `ComfyHost` served with `protocol: "http"`.
 *
 * @since 0.0.3
 * @category models
 */
export interface RemoteHttpOptions {
  /** The host's HTTP RPC endpoint, such as `http://127.0.0.1:8189/rpc`. */
  readonly url: string
  /** Optional bearer token sent as `authorization: Bearer <token>`. */
  readonly token?: Redacted.Redacted | undefined
  /** Extra HTTP headers sent on every RPC request. */
  readonly headers?: Headers.Input | undefined
  /**
   * RPC serialization layer matching the host's `ComfyHost.Options.serialization`.
   * Defaults to `RpcSerialization.layerNdjson` (streaming-friendly over HTTP).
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
    return mapRpcClientError(error)
  }
  return Effect.fail(error)
}

/**
 * RPC header naming the target ComfyUI backend on a multi-backend host.
 *
 * @since 0.0.3
 * @category constants
 */
export const backendHeader = "x-comfy-backend"

/**
 * RPC header naming required backend capability tags (comma-separated) on a
 * multi-backend host.
 *
 * @since 0.0.3
 * @category constants
 */
export const tagsHeader = "x-comfy-tags"

/**
 * RPC header carrying an optional model/checkpoint affinity key for
 * consistent-hashing routers (`ComfyRouter.layerConsistentHash`) on a
 * multi-backend host.
 *
 * @since 0.0.3
 * @category constants
 */
export const affinityHeader = "x-comfy-affinity"

const addRpcHeaders = <A, E, R>(
  self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>,
  headers: Headers.Input
): Effect.Effect<A, E, R> | Stream.Stream<A, E, R> => {
  const extra = Headers.fromInput(headers)
  return Stream.isStream(self)
    ? Stream.updateService(self, RpcClient.CurrentHeaders, (current) => Headers.merge(current, extra))
    : RpcClient.withHeaders(self, extra)
}

/**
 * Attaches `x-comfy-backend` to every outgoing RPC call made inside `self`
 * (either an `Effect` or a `Stream`), pinning calls on a multi-backend host
 * to `backend`. Ignored by direct connections and single-backend `ComfyHost`.
 *
 * When targeting a `MultiHost`, connect with `ClusterClient.layerComfyClient`
 * or `ClusterClient.layerRemote` from `effect-comfy/host` (not
 * `ComfyClient.layerRemote`, which only decodes single-server `HostRpcs` errors).
 *
 * **Example** (Pinning an RPC call to a named backend)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { ComfyClient } from "effect-comfy"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, ComfyClient.backendHeader))
 *
 * Effect.runSync(read.pipe(ComfyClient.withBackend("gpu-0"))) // => Option.some("gpu-0")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withBackend: {
  (backend: string): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, backend: string): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, backend: string): Stream.Stream<A, E, R>
} = Function.dual(2, <A, E, R>(self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>, backend: string) =>
  addRpcHeaders(self, { [backendHeader]: backend })
)

/**
 * Attaches `x-comfy-tags` to every outgoing RPC call made inside `self`
 * (either an `Effect` or a `Stream`), restricting pooled routing on a
 * multi-backend host to backends carrying all given `tags`.
 *
 * When targeting a `MultiHost`, connect with `ClusterClient.layerComfyClient`
 * or `ClusterClient.layerRemote` from `effect-comfy/host` so multi-host errors
 * decode properly.
 *
 * **Example** (Requiring capability tags on pooled RPC calls)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { ComfyClient } from "effect-comfy"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, ComfyClient.tagsHeader))
 *
 * Effect.runSync(read.pipe(ComfyClient.withTags(["flux", "80gb"]))) // => Option.some("flux,80gb")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withTags: {
  (
    tags: ReadonlyArray<string>
  ): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, tags: ReadonlyArray<string>): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, tags: ReadonlyArray<string>): Stream.Stream<A, E, R>
} = Function.dual(2, <A, E, R>(self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>, tags: ReadonlyArray<string>) =>
  addRpcHeaders(self, { [tagsHeader]: Array.join(tags, ",") })
)

/**
 * Attaches `x-comfy-affinity` to every outgoing RPC call made inside `self`
 * (either an `Effect` or a `Stream`), hinting consistent-hashing routers on a
 * multi-backend host (`ComfyRouter.layerConsistentHash`) to prefer the same
 * warm GPU for matching keys. Ignored by direct connections and single-backend
 * `ComfyHost`.
 *
 * **Example** (Attaching a model affinity key to pooled RPC calls)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { ComfyClient } from "effect-comfy"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, ComfyClient.affinityHeader))
 *
 * Effect.runSync(read.pipe(ComfyClient.withAffinity("flux-dev"))) // => Option.some("flux-dev")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withAffinity: {
  (affinityKey: string): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, affinityKey: string): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, affinityKey: string): Stream.Stream<A, E, R>
} = Function.dual(2, <A, E, R>(self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>, affinityKey: string) =>
  addRpcHeaders(self, { [affinityHeader]: affinityKey })
)

/**
 * Calls a single-backend `ComfyHost` over its WebSocket. A call made while
 * the host cannot be reached fails with `ComfyUnreachable` at once, and the
 * client keeps reconnecting for the calls after it. Provide
 * `RpcClient.ConnectionHooks` to run effects as that socket connects and
 * disconnects; the host's own connection to ComfyUI is the host's to observe
 * (`ComfyConnection.state`).
 *
 * To talk to a multi-backend `MultiHost` (which can emit typed `HostError`s
 * such as `UnknownBackend` or `NoAvailableBackend`), use
 * `ClusterClient.layerComfyClient` or `ClusterClient.layerRemote` from
 * `effect-comfy/host`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerRemote = (options: RemoteOptions): Layer.Layer<ComfyClient, never, Socket.WebSocketConstructor> =>
  Layer.effect(
    ComfyClient,
    Effect.map(RpcClient.make(HostRpcs, { flatten: true }), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof HostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof ComfyRpcs>
      >(client, (error) => fromHost(error))
    )
  ).pipe(Layer.provide(socketProtocolLayer(options)))

/**
 * Calls a single-backend `ComfyHost` served with `protocol: "http"` over an
 * `HttpClient` (NDJSON streaming by default). Suits browsers, proxies, and
 * serverless runtimes where WebSockets are unavailable or cookie/Bearer `fetch`
 * is preferred.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRemoteHttp = (options: RemoteHttpOptions): Layer.Layer<ComfyClient, never, HttpClient.HttpClient> =>
  Layer.effect(
    ComfyClient,
    Effect.map(RpcClient.make(HostRpcs, { flatten: true }), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof HostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof ComfyRpcs>
      >(client, (error) => fromHost(error))
    )
  ).pipe(Layer.provide(httpProtocolLayer(options)))

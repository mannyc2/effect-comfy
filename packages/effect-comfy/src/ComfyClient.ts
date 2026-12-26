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
 * - `layerFromConnection` shares an already-provided `ComfyConnection`.
 * - `layerRemote` talks to a `ComfyHost` over a WebSocket.
 * - `layerRemoteHttp` talks to a `ComfyHost` over HTTP (NDJSON streaming).
 * - `layerReplacing` passes the calls on to another `ComfyClient`, but for the
 *   procedures you answer yourself.
 *
 * A `MultiHost` (`effect-comfy/host`) needs `ClusterClient.layerComfyClient`
 * instead, which turns the pool's errors into `ComfyRequestError`s too.
 *
 * Either way the client is the same function, failing only with each
 * procedure's declared errors, so code written against it does not change
 * when ComfyUI moves behind a host (or a pool layer). What only a host adds is
 * reported as a `ComfyRequestError` every procedure declares: a host that
 * cannot be reached is `ComfyUnreachable`, a refused token an `ErrorStatus`
 * 401, and a rate-limited call an `ErrorStatus` 429.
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
import { Context, Effect, Function, Layer, type Redacted, Schema, type Scope, Stream } from "effect"
import { Headers, type HttpClient } from "effect/http"
import { RpcClient, RpcClientError, type RpcGroup, type RpcSerialization } from "effect/rpc"
import type { Socket } from "effect/socket"
import * as ComfyConnection from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { HostRpcs } from "./ComfyHost.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import { whileOpen } from "./internal/clientClosed.ts"
import { type CallError, type Client, type Handlers, replacing } from "./internal/erasedRpc.ts"
import * as IfRunning from "./internal/ifRunning.ts"
import * as InProcess from "./internal/inProcess.ts"
import {
  httpProtocolLayer,
  mapFlatClientErrors,
  mapGuardError,
  mapRpcClientError,
  socketProtocolLayer
} from "./internal/remoteClient.ts"
import { RateLimited, Unauthorized } from "./RpcGuards.ts"

export {
  /**
   * What a call dies with when the layer or the scope that made its client had
   * closed. It is a defect, not an error of the call: the program takes the
   * client out of what keeps it open, as with `Effect.scoped` around only the
   * making of it. Without it the call would end as if its caller had been
   * interrupted, and say nothing.
   *
   * @since 0.0.12
   * @category errors
   */
  ClientClosed
} from "./internal/clientClosed.ts"

/**
 * One function for every procedure in `ComfyRpcs`, called by name:
 * `comfy("ListModels", { folder: "checkpoints" })`, and `comfy("GetQueue")`
 * for one that takes no payload (since 0.0.5; with call options, give
 * `undefined` in its place). A streaming procedure,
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
export class ComfyClient extends Context.Service<ComfyClient, Client<RpcGroup.Rpcs<typeof ComfyRpcs>>>()(
  "effect-comfy/ComfyClient"
) {}

/**
 * Calls ComfyUI in this process through the provided `ComfyConnection`. Use it
 * to share one connection (one WebSocket, one client id) between the client
 * and other users of the connection, such as a `ComfyHost`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerFromConnection: Layer.Layer<ComfyClient, never, ComfyConnection.ComfyConnection> =
  // Pure, so that a bundler leaves the handlers, and all they need, out of a page that only calls a host. Each call
  // needs the mark: Bun keeps all of this when one inside lacks it.
  /* @__PURE__ */ Layer.provide(
    /* @__PURE__ */ Layer.effect(
      ComfyClient,
      /* @__PURE__ */ InProcess.makeClient(/* @__PURE__ */ ComfyRpcs.middleware(IfRunning.HonorIfRunning))
    ),
    [ComfyHandlers.layer, IfRunning.layer]
  )

/**
 * The procedures `layerReplacing` answers itself, by name. Each handler takes
 * what the procedure takes, with the headers of the call after it, and gives
 * what the procedure gives, failing only with its declared errors.
 *
 * @since 0.0.5
 * @category models
 */
export type Replacements = Partial<Handlers<RpcGroup.Rpcs<typeof ComfyRpcs>>>

/**
 * Puts handlers of your own in front of the `ComfyClient` provided, to change
 * what a call does for every caller: retry it, log it, refuse it, answer it
 * from a cache. `replace` gets the client underneath, whichever layer provides
 * it (a server, a host or a pool), and gives the procedures to answer in its
 * place, or an effect that makes them, which can use other services. Every
 * other call goes to the client underneath, with its headers.
 *
 * Clients built this way stack, the last one provided outermost. A call the
 * client underneath makes itself does not come back through the handlers:
 * `RunTemplate` queues its prompt without calling `Run`, so replace both to
 * change every run. In front of the clients of two servers, one such layer
 * makes its handlers once for each.
 *
 * **Example** (Freeing GPU memory and running once more when a run is out of it)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Ref, Stream } from "effect"
 * import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const Retrying = ComfyClient.layerReplacing((comfy) => ({
 *   Run: (payload) =>
 *     Stream.catchTag(comfy("Run", payload), "RunFailed", (error) =>
 *       ComfyError.isOutOfMemory(error)
 *         ? Stream.unwrap(
 *             Effect.as(
 *               comfy("FreeMemory", { unloadModels: true, freeMemory: true }),
 *               // The prompt that failed keeps its id, so the second one needs its own.
 *               comfy("Run", { ...payload, promptId: undefined })
 *             )
 *           )
 *         : Stream.fail(error)
 *     )
 * }))
 *
 * // A ComfyUI whose first prompt runs out of memory.
 * const { Fail, Succeed } = FakeComfy.Outcome.cases
 * const Comfy = Layer.unwrap(
 *   Effect.map(Ref.make(0), (prompts) =>
 *     FakeComfy.layerClientWith({
 *       onPrompt: () =>
 *         Effect.map(Ref.getAndUpdate(prompts, (n) => n + 1), (before) =>
 *           before === 0
 *             ? Fail.make({ nodeId: "3", exceptionType: "torch.OutOfMemoryError", message: "CUDA out of memory" })
 *             : Succeed.make({ outputs: { "9": { images: [FakeComfy.outputImage] } } })
 *         )
 *     })
 *   )
 * )
 *
 * const images = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img })))
 * })
 *
 * const found = await Effect.runPromise(Effect.provide(images, Retrying.pipe(Layer.provide(Comfy))))
 * found.length // => 1
 * ```
 *
 * @since 0.0.5
 * @category layers
 */
export const layerReplacing = <E = never, R = never>(
  replace: (comfy: ComfyClient["Service"]) => Replacements | Effect.Effect<Replacements, E, R>
): Layer.Layer<ComfyClient, E, ComfyClient | Exclude<R, Scope.Scope>> =>
  // Fresh, handlers included: they hold the client underneath, so memoized they
  // would answer for a second client with the first one's server.
  Layer.fresh(
    Layer.effect(ComfyClient, InProcess.makeClient(ComfyRpcs)).pipe(
      Layer.provide(
        ComfyRpcs.toLayer(
          Effect.gen(function* () {
            const comfy = yield* ComfyClient
            const replaced = replace(comfy)
            return replacing(ComfyRpcs, comfy, Effect.isEffect(replaced) ? yield* replaced : replaced)
          })
        )
      )
    )
  )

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
   * proxy headers or cookies in Node/Bun). Omit in browsers. Those that say
   * where a call goes (`x-comfy-backend`, `x-comfy-tags`, `x-comfy-affinity`)
   * are sent with each call instead, and stand for a call that sets none.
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
  /** Extra HTTP headers sent on every RPC request, or with each call, as `RemoteOptions.headers` says. */
  readonly headers?: Headers.Input | undefined
  /**
   * RPC serialization layer matching the host's `ComfyHost.Options.serialization`.
   * Defaults to `RpcSerialization.layerNdjson` (streaming-friendly over HTTP).
   */
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

type Declared = CallError<RpcGroup.Rpcs<typeof ComfyRpcs>>

type HostError = Declared | Unauthorized | RateLimited | RpcClientError.RpcClientError

const isGuardError = Schema.is(Schema.Union([Unauthorized, RateLimited]))
const isRpcClientError = Schema.is(RpcClientError.RpcClientError)

// What only a host fails with, as the `ComfyRequestError` every procedure
// declares. A protocol defect is a bug on one side or the other.
const fromHost = (error: HostError): Effect.Effect<never, Declared> => {
  if (isGuardError(error)) {
    return Effect.fail(mapGuardError(error))
  }
  if (isRpcClientError(error)) {
    return mapRpcClientError(error)
  }
  return Effect.fail(error)
}

/**
 * Merges `headers` into `RpcClient.CurrentHeaders` for every outgoing RPC call
 * made inside `self` — supporting both `Effect` and `Stream` (where Effect's
 * `RpcClient.withHeaders` only accepts `Effect`).
 *
 * Useful for attaching per-call metadata (tenant ids, tracing, or routing
 * middleware headers) to unary and streaming procedures alike. Not for a
 * `ComfyHost` or `MultiHost` token: a host refuses a WebSocket whose upgrade
 * request lacks it, and over HTTP reads at most 64 KiB of a request that lacks
 * it in its own headers, so give it as `token` (or in `headers`) to
 * `layerRemote` or `layerRemoteHttp`. A client that has it there sends no
 * other `authorization` with its calls.
 *
 * **Example** (Attaching a custom RPC header to an effect)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { ComfyClient } from "effect-comfy"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, "x-tenant"))
 *
 * Effect.runSync(read.pipe(ComfyClient.withHeaders({ "x-tenant": "studio-a" }))) // => Option.some("studio-a")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withHeaders: {
  (headers: Headers.Input): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, headers: Headers.Input): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, headers: Headers.Input): Stream.Stream<A, E, R>
} = Function.dual(
  2,
  <A, E, R>(
    self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>,
    headers: Headers.Input
  ): Effect.Effect<A, E, R> | Stream.Stream<A, E, R> => {
    const extra = Headers.fromInput(headers)
    return Stream.isStream(self)
      ? Stream.updateService(self, RpcClient.CurrentHeaders, (current) => Headers.merge(current, extra))
      : RpcClient.withHeaders(self, extra)
  }
)

/**
 * Has the calls made inside `self` (an `Effect` or a `Stream`) go only to a
 * ComfyUI that already runs. For what asks again and again without anybody
 * waiting for it, such as a display of the queue.
 *
 * It matters for a ComfyUI that starts on demand (`effect-comfy/local`), here or
 * behind a `ComfyHost`: these calls neither start it nor keep it or its models
 * from going when nobody else uses it. While it is stopped they fail with
 * `ComfyUnreachable`. Of any other ComfyUI, they are calls like all others.
 *
 * **Example** (Marking a call)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { ComfyClient } from "effect-comfy"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, "x-comfy-if-running"))
 *
 * Effect.runSync(read.pipe(ComfyClient.ifRunning)) // => Option.some("true")
 * ```
 *
 * @since 0.0.10
 * @category headers
 */
export const ifRunning: <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self =
  withHeaders({ [IfRunning.header]: "true" })

const makeRemoteLayer = <R>(protocol: Layer.Layer<RpcClient.Protocol, never, R>): Layer.Layer<ComfyClient, never, R> =>
  Layer.effect(
    ComfyClient,
    Effect.map(whileOpen(RpcClient.make(HostRpcs, { flatten: true })), (client) =>
      mapFlatClientErrors<
        RpcGroup.Rpcs<typeof HostRpcs>,
        RpcClientError.RpcClientError,
        RpcGroup.Rpcs<typeof ComfyRpcs>
      >(client, (error) => fromHost(error))
    )
  ).pipe(Layer.provide(protocol))

/**
 * Calls a `ComfyHost` over its WebSocket. A call made while the host cannot be
 * reached fails with `ComfyUnreachable` at once, and the client keeps
 * reconnecting for the calls after it. The calls in progress fail with it once
 * the host has said nothing for 30 seconds. That is also how long one answer may
 * take to arrive over a slow network: for a large file, use `GetImageStream`,
 * which has that time for each chunk. Provide `RpcClient.ConnectionHooks` to
 * run effects as that socket connects and disconnects; the host's own
 * connection to ComfyUI is the host's to observe (`ComfyConnection.state`).
 *
 * A host refuses a WebSocket without its token by answering the upgrade with
 * 401, which no `WebSocket` reports: the socket only fails to open, as it does
 * when the host is down. Provide an `HttpClient` too, to tell a refused token
 * from an unreachable host: after such a failure the client sends the socket's
 * URL and headers to the host as a plain GET through that client, transforms
 * included, at most once every five seconds. `fetch` is told not to follow a
 * redirect, and an answer from any other URL is ignored. Calls then fail with
 * `ErrorStatus` 401, or 403 for an `origin` header the host refuses.
 * A browser page whose origin the host refuses cannot read that answer, and
 * sees `ComfyUnreachable`, as every caller does without an `HttpClient`.
 *
 * For a `MultiHost`, use `ClusterClient.layerComfyClient` (or
 * `ClusterClient.layerRemote`, for the pool's typed errors) from
 * `effect-comfy/host`: this client decodes only a `ComfyHost`'s errors, so
 * the pool's (`UnknownBackend`, `BackendRequired`, `NoAvailableBackend`)
 * reach it as defects.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerRemote = (options: RemoteOptions): Layer.Layer<ComfyClient, never, Socket.WebSocketConstructor> =>
  makeRemoteLayer(socketProtocolLayer(options))

/**
 * Calls a `ComfyHost` served with `protocol: "http"` over an `HttpClient`
 * (NDJSON streaming by default). Suits browsers, proxies, and serverless
 * runtimes where WebSockets are unavailable or cookie/Bearer `fetch` is
 * preferred. A call the host answers with a bare status fails with
 * `ErrorStatus` and that status: 401 for a token refused before a large body
 * was read, 403 for a browser `Origin` the host does not allow (or a proxy in
 * front of it refusing the request), 413 for a body past the host's
 * `maxBodySize`.
 *
 * For a `MultiHost`, use `ClusterClient.layerComfyClientHttp` (or
 * `ClusterClient.layerRemoteHttp`) from `effect-comfy/host`, as with
 * `layerRemote`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRemoteHttp = (options: RemoteHttpOptions): Layer.Layer<ComfyClient, never, HttpClient.HttpClient> =>
  makeRemoteLayer(httpProtocolLayer(options))

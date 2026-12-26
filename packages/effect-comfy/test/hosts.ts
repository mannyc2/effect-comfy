/**
 * A host that a test opens in front of the fake ComfyUI, and what the test asks
 * of it: as a browser or a proxy does, by its addresses, or through a client.
 */
import { Context, Effect, Layer, Redacted, String } from "effect"
import { Cookies, type Headers, HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyHost, RpcGuards } from "../src/index.ts"
import { ClusterClient, MultiHost } from "../src/host/index.ts"
import type { ComfyBackends, PoolSchema } from "../src/pool/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"
import type { openPool } from "./pools.ts"

export const adminToken = Redacted.make("admin-s3cret")

/** The header that carries `token`. */
export const bearer = (token: Redacted.Redacted) => ({ authorization: `Bearer ${Redacted.value(token)}` })

type Remote = Omit<ComfyClient.RemoteOptions, "url">
type Protocol = ComfyHost.Options["protocol"]

/**
 * Clients of the host whose RPC address is `rpc`. Each is made of what it sends
 * on its connection, the host's token unless told otherwise, and may call
 * another address of the host than that one.
 */
const clientsOf = (rpc: URL, protocol: Protocol) => {
  const connecting =
    <I, S>(
      service: Context.Key<I, S>,
      overHttp: (options: ComfyClient.RemoteHttpOptions) => Layer.Layer<I, never, HttpClient.HttpClient>,
      overWebSocket: (options: ComfyClient.RemoteOptions) => Layer.Layer<I, never, Socket.WebSocketConstructor>
    ) =>
    (sent: Remote = { token: FakeComfy.token }, path = rpc.pathname) => {
      const { href } = new URL(path, rpc)
      const remote: Layer.Layer<I, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =
        protocol === "http"
          ? overHttp({ url: href, ...sent })
          : overWebSocket({ url: String.replace(href, /^http/, "ws"), ...sent })
      return Effect.map(Layer.build(remote), (built) => Context.get(built, service))
    }
  return {
    client: connecting(
      ComfyClient.ComfyClient,
      (remote) => ComfyClient.layerRemoteHttp(remote),
      (remote) => ComfyClient.layerRemote(remote)
    ),
    /** The same service for hosts of several ComfyUIs, which gives their errors as a ComfyUI's. */
    poolClient: connecting(
      ComfyClient.ComfyClient,
      (remote) => ClusterClient.layerComfyClientHttp(remote),
      (remote) => ClusterClient.layerComfyClient(remote)
    ),
    /** One that keeps the errors of a pool and of the host's guards as they are. */
    typedClient: connecting(
      ClusterClient.ClusterClient,
      (remote) => ClusterClient.layerRemoteHttp(remote),
      (remote) => ClusterClient.layerRemote(remote)
    ),
    control: connecting(
      ClusterClient.ClusterControl,
      (remote) => ClusterClient.layerControlRemoteHttp(remote),
      (remote) => ClusterClient.layerControlRemote(remote)
    )
  }
}

// Serves `routes` on a port of its own, and gives its addresses, its clients and a way to send it requests.
const serve = Effect.fnUntraced(function* <R>(routes: Layer.Layer<never, never, R>, protocol: Protocol) {
  const context = yield* Layer.build(
    HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(Layer.provideMerge(nodeHttpServer))
  )
  const url = yield* FakeComfy.hostUrl.pipe(Effect.provide(context))
  const rpc = new URL(String.replace(url, /^ws/, "http"))
  const http = yield* HttpClient.HttpClient
  return {
    /** Its RPC address over HTTP, whose origin is the host's own. */
    rpc,
    send: (method: "GET" | "POST" | "DELETE", path: string, headers: Headers.Input = {}, body?: string) =>
      http.execute(
        HttpClientRequest.make(method)(new URL(path, rpc)).pipe(
          HttpClientRequest.setHeaders(headers),
          body === undefined ? (request) => request : HttpClientRequest.bodyText(body, "application/json")
        )
      ),
    ...clientsOf(rpc, protocol)
  }
})

type Pages<R = never> = Layer.Layer<never, never, HttpRouter.HttpRouter | R>

/**
 * A host of the test's fake, or of the ComfyUI behind `connection`, with
 * `FakeComfy.token` unless `options` have another, and the app's own `pages`
 * beside it.
 */
export const openHost = Effect.fnUntraced(function* (
  options: Partial<ComfyHost.Options> = {},
  around: {
    readonly connection?: ComfyConnection.ComfyConnection["Service"]
    readonly pages?: Pages
  } = {}
) {
  const connection = around.connection ?? (yield* ComfyConnection.ComfyConnection)
  return yield* serve(
    Layer.merge(ComfyHost.layer({ token: FakeComfy.token, ...options }), around.pages ?? Layer.empty).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection))
    ),
    options.protocol
  )
})

/**
 * Logs in at the host's `/session` with the headers `sent`, and gives the one a
 * browser sends from then on, with the cookies it has of that site besides.
 */
export const logIn = (host: Pick<Effect.Success<ReturnType<typeof openHost>>, "send">, sent: Headers.Input) =>
  Effect.map(host.send("POST", "/session", sent), ({ cookies }) => ({
    cookie: `other=1; ${Cookies.toCookieHeader(cookies)}`
  }))

/** The RPC address of one backend of a pool's host. */
export const rpcOf = (id: PoolSchema.BackendId) => `/backends/${id}/rpc`

/**
 * A host of the pool that `openPool` opened, with `FakeComfy.token` unless
 * `options` have another, the app's own `pages` beside it, and `limit` as its
 * limit on calls.
 */
export const openPoolHost = (
  { context }: Pick<Effect.Success<ReturnType<typeof openPool>>, "context">,
  options: Partial<MultiHost.Options> = {},
  around: {
    readonly limit?: RpcGuards.RateLimitOptions
    readonly pages?: Pages<ComfyBackends.ComfyBackends>
  } = {}
) =>
  serve(
    Layer.merge(MultiHost.layer({ token: FakeComfy.token, ...options }), around.pages ?? Layer.empty).pipe(
      Layer.provide(around.limit === undefined ? Layer.empty : RpcGuards.layerRateLimit(around.limit)),
      Layer.provide(Layer.succeedContext(context))
    ),
    options.protocol
  )

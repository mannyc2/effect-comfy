/**
 * A host that a test opens in front of the fake ComfyUI, and what the test asks
 * of it: as a browser or a proxy does, by its addresses, or through a client.
 */
import { Context, Deferred, Effect, Layer, Redacted, String } from "effect"
import { Cookies, type Headers, HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyHost } from "../src/index.ts"
import { ClusterControl, MultiHost } from "../src/host/index.ts"
import { type ComfyBackends, ComfyPool, type PoolSchema } from "../src/pool/index.ts"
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
      overHttp: (options: ComfyClient.RemoteOptions) => Layer.Layer<I, never, HttpClient.HttpClient>,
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
    /** One for hosts of several ComfyUIs, which keeps the errors of a pool as they are. */
    poolClient: connecting(
      ComfyPool.PoolClient,
      (remote) => ComfyPool.layerRemoteHttp(remote),
      (remote) => ComfyPool.layerRemote(remote)
    ),
    control: connecting(
      ClusterControl.ClusterControl,
      (remote) => ClusterControl.layerRemoteHttp(remote),
      (remote) => ClusterControl.layerRemote(remote)
    )
  }
}

/** Serves `routes` on a port of its own, and gives its addresses, its clients and a way to send it requests. */
export const serve = Effect.fnUntraced(function* <E, R>(routes: Layer.Layer<never, E, R>, protocol?: Protocol) {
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
 * beside it. The app calls that ComfyUI itself too, through `own`, as one that
 * also makes pictures for its pages does.
 */
export const openHost = Effect.fnUntraced(function* (
  options: Partial<ComfyHost.Options> = {},
  around: {
    readonly connection?: ComfyConnection.ComfyConnection["Service"]
    readonly pages?: Pages
  } = {}
) {
  const connection = around.connection ?? (yield* ComfyConnection.ComfyConnection)
  const own = yield* Deferred.make<ComfyClient.ComfyClient["Service"]>()
  const app = Layer.effectDiscard(
    Effect.flatMap(ComfyClient.ComfyClient, (comfy) => Deferred.succeed(own, comfy))
  ).pipe(Layer.provide(ComfyClient.layerFromConnection))
  const host = yield* serve(
    Layer.mergeAll(ComfyHost.layer({ token: FakeComfy.token, ...options }), app, around.pages ?? Layer.empty).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection))
    ),
    options.protocol
  )
  return { ...host, own: yield* Deferred.await(own) }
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
 * A host of the pool that `openPool` opened, with `FakeComfy.token` and the
 * router of that pool unless `options` have others, and the app's own `pages`
 * beside it.
 */
export const openPoolHost = (
  { context, router }: Pick<Effect.Success<ReturnType<typeof openPool>>, "context" | "router">,
  options: Partial<MultiHost.Options> = {},
  around: {
    readonly pages?: Pages<ComfyBackends.ComfyBackends>
  } = {}
) =>
  serve(
    Layer.merge(MultiHost.layer({ token: FakeComfy.token, router, ...options }), around.pages ?? Layer.empty).pipe(
      Layer.provide(Layer.succeedContext(context))
    ),
    options.protocol
  )

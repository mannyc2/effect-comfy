/**
 * A host that a test opens in front of the fake ComfyUI, and what the test asks
 * of it: as a browser or a proxy does, by its addresses, or through a client.
 */
import { Context, Effect, Layer, Redacted, String } from "effect"
import { type Headers, HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyHost } from "../src/index.ts"
import { ClusterClient, MultiHost } from "../src/host/index.ts"
import { ComfyBackends } from "../src/pool/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"

export const adminToken = Redacted.make("admin-s3cret")

/** The header that carries `token`. */
export const bearer = (token: Redacted.Redacted) => ({ authorization: `Bearer ${Redacted.value(token)}` })

type Remote = Omit<ComfyClient.RemoteOptions, "url">
type Protocol = ComfyHost.Options["protocol"]

// Serves `routes` on a port of its own, and gives its addresses and a way to send it requests.
const serve = Effect.fnUntraced(function* <R>(routes: Layer.Layer<never, never, R>) {
  const context = yield* Layer.build(
    HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(Layer.provideMerge(nodeHttpServer))
  )
  const url = yield* FakeComfy.hostUrl.pipe(Effect.provide(context))
  const rpc = new URL(String.replace(url, /^ws/, "http"))
  const http = yield* HttpClient.HttpClient
  const send = (method: "GET" | "POST" | "DELETE", path: string, headers: Headers.Input = {}, body?: string) =>
    http.execute(
      HttpClientRequest.make(method)(new URL(path, rpc)).pipe(
        HttpClientRequest.setHeaders(headers),
        body === undefined ? (request) => request : HttpClientRequest.bodyText(body, "application/json")
      )
    )
  /** The service of a client that speaks the host's `protocol`: `overHttp` or `overWebSocket`, built. */
  const connect = <I, S>(
    service: Context.Key<I, S>,
    protocol: Protocol,
    overHttp: (options: ComfyClient.RemoteHttpOptions) => Layer.Layer<I, never, HttpClient.HttpClient>,
    overWebSocket: (options: ComfyClient.RemoteOptions) => Layer.Layer<I, never, Socket.WebSocketConstructor>,
    sent: Remote = { token: FakeComfy.token }
  ) => {
    const remote: Layer.Layer<I, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =
      protocol === "http" ? overHttp({ url: rpc.href, ...sent }) : overWebSocket({ url, ...sent })
    return Effect.map(Layer.build(remote), (built) => Context.get(built, service))
  }
  return { rpc, send, connect }
})

/**
 * A host of the test's fake, or of the ComfyUI behind `connection`, with
 * `FakeComfy.token` unless `options` have another, and the app's own `pages`
 * beside it.
 */
export const openHost = Effect.fnUntraced(function* (
  options: Partial<ComfyHost.Options> = {},
  around: {
    readonly connection?: ComfyConnection.ComfyConnection["Service"]
    readonly pages?: Layer.Layer<never, never, HttpRouter.HttpRouter>
  } = {}
) {
  const connection = around.connection ?? (yield* ComfyConnection.ComfyConnection)
  const { connect, rpc, send } = yield* serve(
    Layer.merge(ComfyHost.layer({ token: FakeComfy.token, ...options }), around.pages ?? Layer.empty).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection))
    )
  )
  const { protocol } = options
  return {
    /** Its RPC address over HTTP, whose origin is the host's own. */
    rpc,
    send,
    /** A client that sends `sent` on its connection. */
    client: (sent?: Remote) =>
      connect(
        ComfyClient.ComfyClient,
        protocol,
        (remote) => ComfyClient.layerRemoteHttp(remote),
        (remote) => ComfyClient.layerRemote(remote),
        sent
      ),
    /** A client for hosts of several ComfyUIs, which reads this one's answers too. */
    clusterClient: (sent?: Remote) =>
      connect(
        ComfyClient.ComfyClient,
        protocol,
        (remote) => ClusterClient.layerComfyClientHttp(remote),
        (remote) => ClusterClient.layerComfyClient(remote),
        sent
      ),
    control: (sent?: Remote) =>
      connect(
        ClusterClient.ClusterControl,
        protocol,
        (remote) => ClusterClient.layerControlRemoteHttp(remote),
        (remote) => ClusterClient.layerControlRemote(remote),
        sent
      )
  }
})

// Fresh, or its parts would be those of the test's own fake.
const named = (name: string) => {
  const fake = Layer.fresh(FakeComfy.layerWith({ features: { name } }).pipe(Layer.provide(nodeHttpServer)))
  return Effect.map(Layer.build(fake), (built) => ({
    connection: { baseUrl: Context.get(built, ComfyConnection.ComfyConnection).baseUrl }
  }))
}

/** A host of two ComfyUIs, `a` and `b`, each of which gives its name as a feature. */
export const openMultiHost = Effect.fnUntraced(function* (options: Partial<MultiHost.Options> = {}) {
  const backends = ComfyBackends.layer({ a: yield* named("a"), b: yield* named("b") }, { healthCheckInterval: false })
  const { connect, rpc, send } = yield* serve(
    MultiHost.layer({ token: FakeComfy.token, ...options }).pipe(Layer.provide(backends))
  )
  return {
    rpc,
    send,
    client: (sent?: Remote) =>
      connect(
        ComfyClient.ComfyClient,
        options.protocol,
        (remote) => ClusterClient.layerComfyClientHttp(remote),
        (remote) => ClusterClient.layerComfyClient(remote),
        sent
      )
  }
})

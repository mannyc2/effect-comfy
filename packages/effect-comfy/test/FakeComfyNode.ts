/**
 * The fake ComfyUI on Node's HTTP server, listening on a free port, with
 * Node's WebSocket for the tests' own clients, which send headers, and
 * `fetch` for their HTTP.
 */
import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpRouter, HttpServer } from "effect/http"
import { ComfyConnection, ComfyHost } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"

/**
 * Ephemeral localhost Node HTTP server layer for tests (fresh per build).
 * Projects only `HttpServer` from `NodeHttpServer.layerTest` so callers keep
 * their own `HttpClient` without `layerTestClient`'s URL prefixing.
 */
export const nodeHttpServer = Layer.fresh(
  Layer.effect(HttpServer.HttpServer, Effect.service(HttpServer.HttpServer)).pipe(
    Layer.provide(NodeHttpServer.layerTest)
  )
)

/** `FakeComfyNode`, answering as `options` say, on a server of its own. */
export const fakeComfyNodeWith = (options: FakeComfy.Options) =>
  FakeComfy.layerWith(options).pipe(
    Layer.provideMerge(Layer.mergeAll(nodeHttpServer, NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer))
  )

export const FakeComfyNode = fakeComfyNodeWith({})

/** Where the unreachable ComfyUI is, as only its host knows. */
export const refusedAddress = "10.1.2.3:8188"

/** Fails every request as a refused connection does, naming the address as Node's does. */
export const refusingHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: `connect ECONNREFUSED ${refusedAddress}` })
      })
    )
  )
)

/**
 * A host with `FakeComfy.token`, at `FakeComfy.hostUrl`, in front of a ComfyUI
 * that never answers.
 */
export const UnreachableComfyHost = HttpRouter.serve(ComfyHost.layer({ token: FakeComfy.token }), {
  disableListenLog: true,
  disableLogger: true
}).pipe(
  Layer.provide(ComfyConnection.layer({ baseUrl: new URL(`http://${refusedAddress}`) })),
  Layer.provide(refusingHttpClient),
  Layer.provideMerge(Layer.merge(nodeHttpServer, NodeSocket.layerWebSocketConstructor))
)

/**
 * A host with `FakeComfy.token` on a Node server of its own, calling ComfyUI
 * through `connection`. `FakeComfy.hostUrl`, provided the built context, is
 * its RPC address.
 */
export const hostThrough = <E, R>(
  connection: Layer.Layer<ComfyConnection.ComfyConnection, E, R>,
  options?: Partial<ComfyHost.Options>
) =>
  HttpRouter.serve(ComfyHost.layer({ token: FakeComfy.token, ...options }), {
    disableListenLog: true,
    disableLogger: true
  }).pipe(Layer.provide(connection), Layer.provideMerge(nodeHttpServer))

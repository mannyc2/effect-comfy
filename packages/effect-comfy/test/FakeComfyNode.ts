/**
 * The fake ComfyUI on Node's HTTP server, listening on a free port, with
 * Node's WebSocket for the tests' own clients, which send headers, and
 * `fetch` for their HTTP.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpRouter } from "effect/http"
import { ComfyConnection, ComfyHost } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"

/** Ephemeral localhost Node HTTP server layer for tests (fresh per build). */
export const nodeHttpServer = Layer.fresh(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }))

const NodeServer = Layer.merge(nodeHttpServer, NodeSocket.layerWebSocketConstructor)

export const FakeComfyNode = FakeComfy.layer.pipe(
  Layer.provideMerge(NodeServer),
  Layer.provideMerge(FetchHttpClient.layer)
)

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
  Layer.provideMerge(NodeServer)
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
  }).pipe(
    Layer.provide(connection),
    Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" }))
  )

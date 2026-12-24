import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { Context, Effect, Layer, Ref, String } from "effect"
import { HttpClient, HttpRouter } from "effect/http"
import { ComfyConnection } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { layerServer } from "../src/index.ts"

/** The ComfyUI behind the console. */
export const FakeBackend = FakeComfy.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeHttpServer.layerTest, NodeSocket.layerWebSocketConstructor))
)

/** Serves the console: its address, a client for it, and how many HTTP requests ComfyUI got from it. */
export const serveConsole = Effect.gen(function* () {
  const connection = yield* ComfyConnection.ComfyConnection
  const asked = yield* Ref.make(0)
  const counting = ComfyConnection.ComfyConnection.of({
    ...connection,
    http: HttpClient.tapRequest(connection.http, () => Ref.update(asked, (count) => count + 1))
  })
  // `Layer.fresh` starts a server of its own, not the one FakeComfy runs on.
  const served = yield* Layer.build(
    HttpRouter.serve(layerServer({ token: FakeComfy.token }), { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, counting)),
      Layer.provideMerge(Layer.fresh(NodeHttpServer.layerTest))
    )
  )
  const rpcUrl = yield* FakeComfy.hostUrl.pipe(Effect.provide(served))
  return {
    rpcUrl,
    origin: new URL(String.replace(rpcUrl, /^ws/, "http")).origin,
    http: Context.get(served, HttpClient.HttpClient),
    asked: Ref.get(asked)
  }
})

/**
 * Share one ComfyUI with other programs and machines, behind a token.
 *
 * This runs a host next to ComfyUI that offers every procedure over one
 * WebSocket and checks a bearer token on connect.
 * 07-share-comfyui-client.ts is a program elsewhere that uses it.
 *
 *   COMFY_HOST_TOKEN=pick-a-long-secret bun run example examples/src/07-share-comfyui.ts
 *
 * It listens on 127.0.0.1:8189. Put it behind TLS (a reverse proxy) before
 * listening on other interfaces: the token travels in a header.
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the example picks Node's HTTP server, as an app would
import { createServer } from "node:http"
import { NodeHttpServer, NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Config, Console, Effect, Layer, type Redacted } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { ComfyConnection, ComfyHost } from "effect-comfy"

/**
 * The host's route: `ComfyHost.layer` adds `/rpc` to an `HttpRouter`, and
 * `HttpRouter.serve` serves that router on whatever `HttpServer` is provided.
 * It calls ComfyUI through the `ComfyConnection` it is given.
 */
export const hostRoutes = (token: Redacted.Redacted) => HttpRouter.serve(ComfyHost.layer({ token }))

export const program = Effect.gen(function* () {
  const token = yield* Config.Redacted("COMFY_HOST_TOKEN")
  const baseUrl = yield* Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188")))
  yield* Console.log("Serving ComfyUI at ws://127.0.0.1:8189/rpc")
  // `Layer.launch` builds the layers and runs until interrupted (Ctrl-C),
  // then closes the server and the connection to ComfyUI.
  return yield* Layer.launch(
    hostRoutes(token).pipe(
      Layer.provide(ComfyConnection.layer({ baseUrl })),
      Layer.provide(NodeHttpServer.layer(createServer, { port: 8189, host: "127.0.0.1" })),
      Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
    )
  )
}).pipe(
  // `Config.Redacted` fails when COMFY_HOST_TOKEN is not set.
  Effect.catchTag("ConfigError", () => Console.error("Set COMFY_HOST_TOKEN to the token callers must send."))
)

if (import.meta.main) {
  NodeRuntime.runMain(program)
}

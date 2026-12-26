import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Config, ConfigProvider, Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpServer } from "effect/http"
import { ComfyConnection } from "effect-comfy"
import { ClusterClient } from "effect-comfy/host"
import { PoolSchema } from "effect-comfy/pool"
import { inspectAndQueue, multiHostRoutes, program, statsOnBackend } from "../src/11-multi-backend-host.ts"
import { FakeComfy, FakeComfyLive, Samples } from "./fake.ts"

const fakeGpu = Effect.map(Layer.build(Layer.fresh(FakeComfyLive)), (context) => ({
  connection: { baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl }
}))

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

// The example's host, on its own server at a free port, in front of two fake
// ComfyUIs. Succeeds with its address.
const startHost = Effect.gen(function* () {
  const backends = { [gpu0]: yield* fakeGpu, [gpu1]: yield* fakeGpu }
  const context = yield* Layer.build(
    multiHostRoutes(backends, FakeComfy.token).pipe(
      // The test server's own client calls nothing but that server.
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(Layer.fresh(NodeHttpServer.layerTest))
    )
  )
  const { address } = Context.get(context, HttpServer.HttpServer)
  return "port" in address ? `127.0.0.1:${address.port}` : yield* Effect.die("not on TCP")
})

layer(Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor))("11-multi-backend-host", (it) => {
  it.effect("queues a prompt on one of two GPUs, and says which", () =>
    Effect.gen(function* () {
      const options = { url: `ws://${yield* startHost}/rpc`, token: FakeComfy.token }
      const clients = yield* Layer.build(
        Layer.mergeAll(
          ClusterClient.layerRemote(options),
          ClusterClient.layerControlRemote(options),
          ClusterClient.layerComfyClient(options)
        )
      )
      const { backends, location } = yield* Effect.provideContext(inspectAndQueue(Samples.txt2img), clients)
      assert.deepStrictEqual(
        Array.map(backends, ({ id }) => id),
        [gpu0, gpu1]
      )
      assert.include([gpu0, gpu1], location.backendId)
      const { system } = yield* Effect.provideContext(statsOnBackend(gpu1), clients)
      assert.strictEqual(system.comfyui_version, FakeComfy.systemStats.system.comfyui_version)
    })
  )

  it.effect("tells a monitor that both GPUs are ready, and its metrics", () =>
    Effect.gen(function* () {
      const host = `http://${yield* startHost}`
      const http = yield* HttpClient.HttpClient
      const ready = yield* http.get(`${host}/readyz`)
      assert.deepStrictEqual(yield* ready.json, { status: "ready", ready: 2, total: 2 })
      const metrics = yield* http.get(`${host}/metrics`)
      assert.include(yield* metrics.text, "comfy_backend_healthy")
    })
  )

  it.effect.each<readonly [settings: Readonly<Record<string, string>>, named: string]>([
    [{}, "COMFY_HOST_TOKEN"],
    [{ COMFY_HOST_TOKEN: "secret", GPU_1_URL: "gpu-1" }, "GPU_1_URL"]
  ])("with %j does not start, and names %s", ([settings, named]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(program).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(settings))
      )
      assert.instanceOf(error, Config.ConfigError)
      assert.include(error.message, named)
    })
  )
})

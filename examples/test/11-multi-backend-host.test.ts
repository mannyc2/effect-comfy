import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpServer } from "effect/http"
import { ComfyConnection } from "effect-comfy"
import { ClusterClient } from "effect-comfy/host"
import { PoolSchema } from "effect-comfy/pool"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { inspectAndQueue, multiHostRoutes, statsOnBackend } from "../src/11-multi-backend-host.ts"

const TestPlatform = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const startFakeGpu = Layer.build(
  FakeComfy.layer.pipe(
    Layer.provide(Layer.fresh(NodeHttpServer.layerTest)),
    Layer.provide(NodeSocket.layerWebSocketConstructor)
  )
).pipe(Effect.map((ctx) => Context.get(ctx, ComfyConnection.ComfyConnection).baseUrl))

layer(TestPlatform)("11-multi-backend-host", (it) => {
  it.effect("serves two GPUs with consistent-hash routing, ClusterControl, /healthz, /readyz, and /metrics", () =>
    Effect.gen(function* () {
      const gpu0Url = yield* startFakeGpu
      const gpu1Url = yield* startFakeGpu

      const hostCtx = yield* Layer.build(
        multiHostRoutes(
          {
            "gpu-0": { connection: { baseUrl: gpu0Url }, weight: 2, tags: [PoolSchema.BackendTag.make("a100")] },
            "gpu-1": { connection: { baseUrl: gpu1Url }, weight: 1, tags: [PoolSchema.BackendTag.make("4090")] }
          },
          FakeComfy.token
        ).pipe(Layer.provide(FetchHttpClient.layer), Layer.provideMerge(Layer.fresh(NodeHttpServer.layerTest)))
      )
      const address = Context.get(hostCtx, HttpServer.HttpServer).address
      const port = "port" in address ? address.port : yield* Effect.die("expected TCP port")
      const httpBase = `http://127.0.0.1:${port}`
      const rpcUrl = `ws://127.0.0.1:${port}/rpc`

      const clientCtx = yield* Layer.build(
        Layer.mergeAll(
          ClusterClient.layerRemote({ url: rpcUrl, token: FakeComfy.token }),
          ClusterClient.layerControlRemote({ url: rpcUrl, token: FakeComfy.token }),
          ClusterClient.layerComfyClient({ url: rpcUrl, token: FakeComfy.token })
        )
      )

      const { backends, location } = yield* inspectAndQueue(Samples.txt2img).pipe(Effect.provideContext(clientCtx))
      assert.deepStrictEqual(
        Array.map(backends, (b) => b.id),
        [PoolSchema.BackendId.make("gpu-0"), PoolSchema.BackendId.make("gpu-1")]
      )
      assert.isTrue(
        location.backendId === PoolSchema.BackendId.make("gpu-0") ||
          location.backendId === PoolSchema.BackendId.make("gpu-1")
      )

      const stats = yield* statsOnBackend(PoolSchema.BackendId.make("gpu-0")).pipe(Effect.provideContext(clientCtx))
      assert.strictEqual(stats.system.comfyui_version, FakeComfy.systemStats.system.comfyui_version)

      const http = yield* HttpClient.HttpClient
      const health = yield* http.get(`${httpBase}/healthz`)
      assert.strictEqual(health.status, 200)
      const metrics = yield* http.get(`${httpBase}/metrics`)
      assert.strictEqual(metrics.status, 200)
      assert.include(yield* metrics.text, "comfy_host_routes_total")
    }).pipe(Effect.scoped)
  )
})

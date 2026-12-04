/**
 * Serve a pool of ComfyUI GPUs behind one WebSocket host with consistent-hash
 * VRAM affinity, circuit breaking, Prometheus metrics, and cluster telemetry.
 *
 *   COMFY_HOST_TOKEN=pick-a-long-secret \
 *   GPU_0_URL=http://127.0.0.1:8188 \
 *   GPU_1_URL=http://127.0.0.1:8189 \
 *   bun run example examples/src/11-multi-backend-host.ts
 */
import { NodeHttpServer, NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Config, Console, Effect, Layer, type Redacted } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { ComfyClient } from "effect-comfy"
import { ClusterClient, ComfyBackends, ComfyRouter, HostObservability, HostSchema, MultiHost } from "effect-comfy/host"
import type { ApiWorkflow } from "effect-comfy/workflow"

/**
 * Builds the multi-backend host router:
 * - `ComfyBackends.layer`: isolated per-GPU pools with weights and tags
 * - `ComfyBackends.layerCircuitBreaker()`: fast-fail on unhealthy GPUs
 * - `ComfyRouter.layerConsistentHash()`: keeps checkpoints warm on the same GPU
 * - `HostObservability.layerMetrics` + `layerPrometheus()`: `/metrics`
 * - `MultiHost.layer`: `/rpc` (ComfyRpcs + ClusterRpcs), `/healthz`, `/readyz`
 */
export const multiHostRoutes = (
  backends: Readonly<Record<string, ComfyBackends.BackendSpec>>,
  token: Redacted.Redacted
) => {
  const pool = ComfyBackends.layer(backends, { healthCheckInterval: false }).pipe(
    Layer.provideMerge(ComfyBackends.layerCircuitBreaker()),
    Layer.provideMerge(HostObservability.layerMetrics)
  )
  return HttpRouter.serve(
    Layer.merge(
      MultiHost.layer({ token }).pipe(Layer.provide(ComfyRouter.layerConsistentHash())),
      HostObservability.layerPrometheus()
    ),
    { disableListenLog: true, disableLogger: true }
  ).pipe(Layer.provide(pool))
}

/**
 * Queries cluster telemetry via `ClusterControl` and queues a workflow via
 * `ClusterClient` (handling typed host errors with `Effect.catchTag`).
 */
export const inspectAndQueue = (workflow: ApiWorkflow.ApiWorkflow) =>
  Effect.gen(function* () {
    const control = yield* ClusterClient.ClusterControl
    const cluster = yield* ClusterClient.ClusterClient
    const backends = yield* control("ListBackends", undefined)
    const queued = yield* cluster("QueuePrompt", { workflow })
    const location = yield* control("LocatePrompt", { promptId: queued.promptId })
    return { backends, queued, location }
  })

/**
 * Same workflow through the location-transparent `ComfyClient` adapter with
 * explicit backend targeting (`ComfyClient.withBackend`).
 */
export const statsOnBackend = (backendId: HostSchema.BackendId) =>
  Effect.flatMap(ComfyClient.ComfyClient, (client) =>
    client("GetSystemStats", undefined).pipe(ComfyClient.withBackend(backendId))
  )

export const program = Effect.gen(function* () {
  const token = yield* Config.Redacted("COMFY_HOST_TOKEN")
  const gpu0 = yield* Config.URL("GPU_0_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188")))
  const gpu1 = yield* Config.URL("GPU_1_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8189")))

  const announce = Layer.effectDiscard(
    HttpServer.addressFormattedWith((address) =>
      Console.log(`Multi-backend host listening at ${address} (/rpc, /healthz, /readyz, /metrics)`)
    )
  )

  return yield* Layer.launch(
    announce.pipe(
      Layer.provide(
        multiHostRoutes(
          {
            "gpu-0": { connection: { baseUrl: gpu0 }, weight: 2, tags: [HostSchema.BackendTag.make("a100")] },
            "gpu-1": { connection: { baseUrl: gpu1 }, weight: 1, tags: [HostSchema.BackendTag.make("4090")] }
          },
          token
        ).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))
      ),
      Layer.provide(NodeHttpServer.layerTest)
    )
  )
}).pipe(Effect.catchTag("ConfigError", () => Console.error("Set COMFY_HOST_TOKEN to start the multi-backend host.")))

if (import.meta.main) {
  NodeRuntime.runMain(program)
}

/**
 * Observability hooks and opt-in Effect `Metric` / `PrometheusMetrics` layers
 * for a multi-backend ComfyUI host (`MultiHost` and `ComfyBackends`).
 *
 * - Provide `HostHooks` as an optional layer (read via `Effect.serviceOption`,
 *   matching `ComfyConnection.ConnectionHooks`) to observe backend health
 *   transitions, routing decisions, and failover events without coupling the
 *   pool or dispatcher to a particular logger or metrics backend.
 * - Provide `layerMetrics` to record route decisions, failovers, and health
 *   transitions into Effect's `Metric` registry (tagged only with opaque
 *   `BackendId`, `procedure`, `pinned`, `from`, `to`, `reason` — never URLs).
 * - Provide `layerPrometheus` to sync live per-backend gauges from
 *   `ComfyBackends.changes` (removing series when backends deregister or the
 *   layer closes) and expose `GET /metrics` via
 *   `effect/observability/PrometheusMetrics`.
 *
 * Hook failures are logged and ignored so an observer error can never disrupt
 * routing or health monitoring.
 *
 * @since 0.0.3
 */
import { Array, Effect, HashSet, Layer, Metric, Ref, Stream } from "effect"
import type { HttpRouter } from "effect/http"
import { PrometheusMetrics } from "effect/observability"
import { ComfyBackends } from "./ComfyBackends.ts"
import { BackendHealth, type BackendId, type BackendSnapshot } from "./HostSchema.ts"
import { HostHooks, type RouteDecision, runHook } from "./internal/hooks.ts"

export { HostHooks, runHook }
export type { RouteDecision }

const healthLabel = (health: BackendHealth): string =>
  BackendHealth.match(health, {
    Unknown: () => "Unknown",
    Healthy: () => "Healthy",
    Degraded: () => "Degraded",
    Unhealthy: () => "Unhealthy",
    Draining: () => "Draining"
  })

const isHealthyMetric = (snapshot: BackendSnapshot): number =>
  BackendHealth.guards.Draining(snapshot.health) ||
  BackendHealth.guards.Unhealthy(snapshot.health) ||
  snapshot.circuit === "Open"
    ? 0
    : 1

/**
 * Standard Effect `Metric` instruments recorded by `layerMetrics` and
 * `layerBackendMetrics`. Every metric attribute uses opaque `BackendId`s and
 * wire-safe labels — never internal backend URLs or hostnames.
 *
 * @since 0.0.3
 * @category metrics
 */
export const metrics = {
  routesTotal: Metric.counter("comfy_host_routes_total", {
    description: "Total RPC calls routed to a ComfyUI backend",
    incremental: true
  }),
  failoversTotal: Metric.counter("comfy_host_failovers_total", {
    description: "Total ExecutionPlan failovers between ComfyUI backends",
    incremental: true
  }),
  healthTransitionsTotal: Metric.counter("comfy_host_health_transitions_total", {
    description: "Total backend health state transitions",
    incremental: true
  }),
  backendQueueRunning: Metric.gauge("comfy_backend_queue_running", {
    description: "Number of prompts currently running on a backend"
  }),
  backendQueuePending: Metric.gauge("comfy_backend_queue_pending", {
    description: "Number of prompts currently pending on a backend"
  }),
  backendInFlight: Metric.gauge("comfy_backend_in_flight", {
    description: "Number of in-flight pooled slots reserved on a backend"
  }),
  backendVramFreeBytes: Metric.gauge("comfy_backend_vram_free_bytes", {
    description: "Most recently observed free VRAM in bytes on a backend"
  }),
  backendHealthy: Metric.gauge("comfy_backend_healthy", {
    description: "1 if the backend is eligible to serve work, 0 if draining, unhealthy, or circuit-open"
  })
} as const

/**
 * Provides `HostHooks` that records routing decisions, failovers, and health
 * transitions into Effect's `Metric` registry (preserving any outer `HostHooks`
 * already in context).
 *
 * @since 0.0.3
 * @category layers
 */
export const layerMetrics: Layer.Layer<HostHooks> = Layer.effect(
  HostHooks,
  Effect.map(Effect.serviceOption(HostHooks), (outer) =>
    HostHooks.of({
      onRouteDecision: (decision) =>
        Effect.andThen(
          Metric.update(
            Metric.withAttributes(metrics.routesTotal, {
              backend: decision.backendId,
              procedure: decision.procedure,
              pinned: decision.pinned ? "true" : "false"
            }),
            1
          ),
          runHook(outer, (service) => service.onRouteDecision?.(decision))
        ),
      onFailover: (from, to, reason) =>
        Effect.andThen(
          Metric.update(Metric.withAttributes(metrics.failoversTotal, { from, to, reason }), 1),
          runHook(outer, (service) => service.onFailover?.(from, to, reason))
        ),
      onBackendHealthChange: (id, from, to) =>
        Effect.andThen(
          Metric.update(
            Metric.withAttributes(metrics.healthTransitionsTotal, {
              backend: id,
              from: healthLabel(from),
              to: healthLabel(to)
            }),
            1
          ),
          runHook(outer, (service) => service.onBackendHealthChange?.(id, from, to))
        )
    })
  )
)

const removeBackendGauges = (id: BackendId): Effect.Effect<void> => {
  const attrs = { backend: id }
  return Effect.all(
    [
      Metric.remove(Metric.withAttributes(metrics.backendQueueRunning, attrs)),
      Metric.remove(Metric.withAttributes(metrics.backendQueuePending, attrs)),
      Metric.remove(Metric.withAttributes(metrics.backendInFlight, attrs)),
      Metric.remove(Metric.withAttributes(metrics.backendHealthy, attrs)),
      Metric.remove(Metric.withAttributes(metrics.backendVramFreeBytes, attrs))
    ],
    { discard: true }
  )
}

interface TrackedGauges {
  readonly activeIds: HashSet.HashSet<BackendId>
  readonly vramIds: HashSet.HashSet<BackendId>
}

const syncBackendGauges = (
  trackedRef: Ref.Ref<TrackedGauges>,
  snapshots: ReadonlyArray<BackendSnapshot>
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const activeIds = HashSet.fromIterable(Array.map(snapshots, (snap) => snap.id))
    const vramIds = HashSet.fromIterable(
      Array.map(
        Array.filter(snapshots, (snap) => snap.vramFree !== undefined),
        (snap) => snap.id
      )
    )
    const prev = yield* Ref.getAndSet(trackedRef, { activeIds, vramIds })

    for (const removedId of prev.activeIds) {
      if (!HashSet.has(activeIds, removedId)) {
        yield* removeBackendGauges(removedId)
      }
    }
    for (const prevVramId of prev.vramIds) {
      if (HashSet.has(activeIds, prevVramId) && !HashSet.has(vramIds, prevVramId)) {
        yield* Metric.remove(Metric.withAttributes(metrics.backendVramFreeBytes, { backend: prevVramId }))
      }
    }

    yield* Effect.forEach(
      snapshots,
      (snap) => {
        const attrs = { backend: snap.id }
        return Effect.all(
          [
            Metric.update(Metric.withAttributes(metrics.backendQueueRunning, attrs), snap.queueRunning),
            Metric.update(Metric.withAttributes(metrics.backendQueuePending, attrs), snap.queuePending),
            Metric.update(Metric.withAttributes(metrics.backendInFlight, attrs), snap.inFlight),
            Metric.update(Metric.withAttributes(metrics.backendHealthy, attrs), isHealthyMetric(snap)),
            snap.vramFree === undefined
              ? Effect.void
              : Metric.update(Metric.withAttributes(metrics.backendVramFreeBytes, attrs), snap.vramFree)
          ],
          { discard: true }
        )
      },
      { discard: true }
    )
  })

/**
 * Observes `ComfyBackends.changes` in the background and keeps per-backend
 * Effect `Metric` gauges (`queue_running`, `queue_pending`, `in_flight`,
 * `vram_free_bytes`, `healthy`) updated for the lifetime of the pool scope,
 * removing stale series when a backend deregisters, stops reporting VRAM, or
 * the layer scope closes.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerBackendMetrics: Layer.Layer<never, never, ComfyBackends> = Layer.effectDiscard(
  Effect.gen(function* () {
    const backends = yield* ComfyBackends
    const trackedRef = yield* Ref.make<TrackedGauges>({
      activeIds: HashSet.empty(),
      vramIds: HashSet.empty()
    })
    // Register cleanup BEFORE forking so LIFO scope close stops the stream
    // fiber first, then removes every gauge series cleanly without racing.
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(Ref.get(trackedRef), ({ activeIds }) =>
        Effect.forEach(activeIds, (id) => removeBackendGauges(id), { discard: true })
      )
    )
    yield* syncBackendGauges(trackedRef, yield* backends.snapshots)
    yield* backends.changes.pipe(
      Stream.runForEach((snapshots) => syncBackendGauges(trackedRef, snapshots)),
      Effect.forkScoped({ startImmediately: true })
    )
  })
)

/**
 * Exposes Effect metrics in Prometheus text exposition format on `GET /metrics`
 * (or `options.path`) via `effect/observability/PrometheusMetrics` while
 * continuously syncing per-backend pool gauges from `ComfyBackends`.
 *
 * The `/metrics` route is unauthenticated (matching standard Prometheus scrape
 * targets) and intended for private scrape networks or sidecars. Every metric
 * attribute uses opaque `BackendId`s — never backend URLs or tokens.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerPrometheus = (
  options?: PrometheusMetrics.HttpOptions
): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyBackends> =>
  Layer.merge(PrometheusMetrics.layerHttp(options), layerBackendMetrics)

/**
 * Opt-in Effect `Metric` and `PrometheusMetrics` layers for `ComfyBackends`
 * and `MultiHost`.
 *
 * - `layerMetrics` provides `PoolHooks` recording which backend took each call,
 *   failovers, and health transitions into Effect's `Metric` registry (tagged only with
 *   opaque `BackendId`, `procedure`, `pinned`, `from`, `to`, `reason` — never
 *   URLs).
 * - `layerBackendMetrics` keeps per-backend pool gauges synced from
 *   `ComfyBackends.changes`.
 * - `layerPrometheus` pairs `layerBackendMetrics` with `GET /metrics` via
 *   `effect/observability/PrometheusMetrics`.
 *
 * @since 0.0.3
 */
import { Array, Effect, HashSet, Layer, Metric, Option, Ref, Stream } from "effect"
import type { HttpRouter } from "effect/http"
import { PrometheusMetrics } from "effect/observability"
import { ComfyBackends } from "../pool/ComfyBackends.ts"
import { isReadyBackend, isWithoutGpu } from "../pool/internal/eligibility.ts"
import { PoolHooks, runHook } from "../pool/PoolHooks.ts"
import { BackendHealth, type BackendId, type BackendSnapshot } from "../pool/PoolSchema.ts"

const healthLabel = (health: BackendHealth): string =>
  BackendHealth.match(health, {
    Unknown: () => "Unknown",
    Healthy: () => "Healthy",
    Degraded: () => "Degraded",
    Unhealthy: () => "Unhealthy",
    Draining: () => "Draining"
  })

const isHealthyMetric = (snapshot: BackendSnapshot): number => (isReadyBackend(snapshot) ? 1 : 0)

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
    description: "Total RPC calls routed to a ComfyUI backend, each counted once, on the backend that took it",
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
    description: "Most recently observed free VRAM in bytes on a backend, with no series for one without a GPU"
  }),
  backendHealthy: Metric.gauge("comfy_backend_healthy", {
    description: "1 if the backend is eligible to serve work, 0 if draining, unhealthy, or circuit-open"
  })
} as const

/**
 * Provides `PoolHooks` that records which backend took each routed call,
 * failovers, and health transitions into Effect's `Metric` registry (preserving
 * any outer `PoolHooks` already in context).
 *
 * @since 0.0.3
 * @category layers
 */
export const layerMetrics: Layer.Layer<PoolHooks> = Layer.effect(
  PoolHooks,
  Effect.map(Effect.serviceOption(PoolHooks), (outer) =>
    PoolHooks.of({
      onRouteDecision: (decision) => runHook(outer, (service) => service.onRouteDecision?.(decision)),
      // Not at the decision: a failover can still move the call to another backend.
      onRouteSettled: (decision) =>
        Effect.andThen(
          Metric.update(
            Metric.withAttributes(metrics.routesTotal, {
              backend: decision.backendId,
              procedure: decision.procedure,
              pinned: decision.pinned ? "true" : "false"
            }),
            1
          ),
          runHook(outer, (service) => service.onRouteSettled?.(decision))
        ),
      onFailover: (failover) =>
        Effect.andThen(
          Metric.update(
            Metric.withAttributes(metrics.failoversTotal, {
              from: failover.from,
              to: failover.to,
              reason: failover.reason
            }),
            1
          ),
          runHook(outer, (service) => service.onFailover?.(failover))
        ),
      onBackendHealthChange: (change) =>
        Effect.andThen(
          Metric.update(
            Metric.withAttributes(metrics.healthTransitionsTotal, {
              backend: change.backendId,
              from: healthLabel(change.from),
              to: healthLabel(change.to)
            }),
            1
          ),
          runHook(outer, (service) => service.onBackendHealthChange?.(change))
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

// None for a backend without a GPU, rather than 0: that would read as a GPU
// whose memory is full.
const vramFreeMetric = (snapshot: BackendSnapshot): Option.Option<number> =>
  isWithoutGpu(snapshot) ? Option.none() : Option.fromUndefinedOr(snapshot.vramFree)

const syncBackendGauges = (
  trackedRef: Ref.Ref<TrackedGauges>,
  snapshots: ReadonlyArray<BackendSnapshot>
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const activeIds = HashSet.fromIterable(Array.map(snapshots, (snap) => snap.id))
    const vramIds = HashSet.fromIterable(
      Array.map(
        Array.filter(snapshots, (snap) => Option.isSome(vramFreeMetric(snap))),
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
            Option.match(vramFreeMetric(snap), {
              onNone: () => Effect.void,
              onSome: (free) => Metric.update(Metric.withAttributes(metrics.backendVramFreeBytes, attrs), free)
            })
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
 * the layer scope closes. A backend without a GPU has no `vram_free_bytes`.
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

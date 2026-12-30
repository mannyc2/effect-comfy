/**
 * Opt-in Effect `Metric` and `PrometheusMetrics` layers for `ComfyBackends`
 * and `MultiHost`.
 *
 * - `layerMetrics` records which backend took each call, failovers, and health
 *   transitions into Effect's `Metric` registry, and keeps gauges of each
 *   backend (tagged only with opaque `BackendId`, `procedure`, `pinned`,
 *   `from`, `to`, `reason` — never URLs).
 * - `layerPrometheus` pairs `layerMetrics` with `GET /metrics` via
 *   `effect/observability/PrometheusMetrics`.
 *
 * @since 0.0.3
 */
import { Array, Effect, HashSet, Layer, Metric, Option, Ref, Stream } from "effect"
import type { HttpRouter } from "effect/http"
import { PrometheusMetrics } from "effect/observability"
import { ComfyBackends } from "../pool/ComfyBackends.ts"
import { isReadyBackend, isWithoutGpu } from "../pool/internal/eligibility.ts"
import { oncePerPool } from "../pool/internal/oncePerPool.ts"
import * as PoolHooks from "../pool/PoolHooks.ts"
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
 * Standard Effect `Metric` instruments recorded by `layerMetrics`. Every metric
 * attribute uses opaque `BackendId`s and wire-safe labels — never internal
 * backend URLs or hostnames.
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
    description: "Total moves of a call from a ComfyUI backend that failed to the next one",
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

// Counts what the pool did.
const layerCounters = PoolHooks.layer({
  // Not at the decision: a failover can still move the call to another backend.
  onRouteSettled: (decision) =>
    Metric.update(
      Metric.withAttributes(metrics.routesTotal, {
        backend: decision.backendId,
        procedure: decision.procedure,
        pinned: decision.pinned ? "true" : "false"
      }),
      1
    ),
  onFailover: (failover) =>
    Metric.update(
      Metric.withAttributes(metrics.failoversTotal, {
        from: failover.from,
        to: failover.to,
        reason: failover.reason
      }),
      1
    ),
  onBackendHealthChange: (change) =>
    Metric.update(
      Metric.withAttributes(metrics.healthTransitionsTotal, {
        backend: change.backendId,
        from: healthLabel(change.from),
        to: healthLabel(change.to)
      }),
      1
    )
})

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

// Says how each backend is, from `ComfyBackends.changes`.
const layerGauges = oncePerPool(
  Layer.effectDiscard(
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
      yield* backends.changes.pipe(
        Stream.runForEach((snapshots) => syncBackendGauges(trackedRef, snapshots)),
        Effect.forkScoped({ startImmediately: true })
      )
    })
  )
)

/**
 * Records what the pool does in Effect's `Metric` registry (`metrics`): which
 * backend took each routed call, failovers, and health transitions, from when
 * it is built (see `PoolHooks.layerEffect`), and gauges of each backend.
 *
 * It counts once for each pool, however many hosts and servers over that pool
 * have it, in the `Metric.MetricRegistry` of the first. Servers in one program
 * share that unless they are given their own, so `GET /metrics` of each tells of
 * the whole pool.
 *
 * A gauge's series ends when its backend deregisters, stops reporting VRAM, or
 * the last layer over the pool closes. A backend without a GPU has no
 * `vram_free_bytes`.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerMetrics: Layer.Layer<never, never, ComfyBackends> = Layer.merge(layerCounters, layerGauges)

/**
 * Exposes Effect metrics in Prometheus text exposition format on `GET /metrics`
 * (or `options.path`) via `effect/observability/PrometheusMetrics`, `layerMetrics`
 * among them, which it brings along.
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
  Layer.merge(PrometheusMetrics.layerHttp(options), layerMetrics)

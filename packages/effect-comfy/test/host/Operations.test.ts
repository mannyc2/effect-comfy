/** What a host of several ComfyUIs tells those who run it, without a login: its probes and its metrics. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Metric, Ref, String } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { HostObservability } from "../../src/host/index.ts"
import { PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { openPoolHost } from "../hosts.ts"
import { answers, down, only, up } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"

const processor = {
  name: "cpu",
  type: "cpu",
  index: null,
  vram_total: 64e9,
  vram_free: 48e9,
  torch_vram_total: 64e9,
  torch_vram_free: 48e9
}

const isDrained = 'comfy_backend_healthy{backend="gpu-1"} 0'

layer(Platform)("The probes of a host of several ComfyUIs", (test) => {
  test.effect("say that it runs, and how many of its backends take work", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      const { send } = yield* openPoolHost(pool)
      const probe = Effect.fnUntraced(function* (path: string) {
        const { headers, json, status } = yield* send("GET", path)
        assert.strictEqual(headers["cache-control"], "no-store")
        return { status, type: headers["content-type"], body: yield* json }
      })
      const json = "application/json"
      assert.deepStrictEqual(yield* probe("/readyz"), {
        status: 200,
        type: json,
        body: { status: "ready", ready: 2, total: 2 }
      })
      yield* pool.backends.drain(gpu0)
      assert.deepStrictEqual(yield* probe("/readyz"), {
        status: 200,
        type: json,
        body: { status: "ready", ready: 1, total: 2 }
      })
      yield* pool.backends.drain(gpu1)
      const unready = yield* probe("/readyz")
      assert.strictEqual(unready.status, 503)
      assert.strictEqual(unready.type, "application/problem+json")
      assert.deepInclude(unready.body, { status: 503, ready: 0, total: 2 })
      assert.deepStrictEqual(yield* probe("/healthz"), {
        status: 200,
        type: json,
        body: { status: "ok", backends: 2 }
      })
    }).pipe(Effect.scoped)
  )

  test.effect("count out a backend with its circuit open", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}], { circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1) } })
      const { send } = yield* openPoolHost(pool)
      yield* pool.reach(gpu0, down)
      yield* pool.backends.probe(gpu0)
      yield* pool.until(gpu0, ({ circuit }) => circuit === "Open")
      assert.strictEqual((yield* send("GET", "/readyz")).status, 503)
      assert.strictEqual((yield* send("GET", "/healthz")).status, 200)
    }).pipe(Effect.scoped)
  )

  test.effect("are not there when they are turned off", () =>
    Effect.gen(function* () {
      const { send } = yield* openPoolHost(yield* openPool([{}]), { healthEndpoints: false })
      assert.strictEqual((yield* send("GET", "/healthz")).status, 404)
      assert.strictEqual((yield* send("GET", "/readyz")).status, 404)
    }).pipe(Effect.scoped)
  )
})

layer(Platform)("The metrics of a host of several ComfyUIs", (test) => {
  test.effect("tell of each backend while the pool has it, and of what the pool did with it", () =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const taken = yield* Ref.make<ReadonlyArray<string>>([])
        const pool = yield* openPool([{}, {}], {
          order: [gpu0, gpu1],
          hooks: { onRouteSettled: ({ backendId }) => Ref.update(taken, (all) => Array.append(all, backendId)) }
        })
        const host = yield* openPoolHost(pool, {}, { pages: HostObservability.layerPrometheus() })
        // As another server over the pool has it.
        yield* Layer.build(HostObservability.layerMetrics.pipe(Layer.provide(Layer.succeedContext(pool.context))))
        // The lines of the page that tell of a backend, once `holds` is true of them.
        const linesOf = (id: string, holds: (lines: ReadonlyArray<string>) => boolean) =>
          host.send("GET", "/metrics").pipe(
            Effect.flatMap(({ text }) => text),
            Effect.map((text) => Array.filter(String.split(text, "\n"), (line) => String.includes(line, `"${id}"`))),
            Effect.repeat({ until: holds })
          )
        yield* pool.reach(gpu0, down)
        yield* (yield* host.poolClient())("GetObjectInfo", {})
        yield* PoolRouting.withBackend(pool.pool("GetSystemStats"), gpu1)
        yield* pool.on(gpu1, ({ QueuePrompt }) => QueuePrompt({ workflow: workflow("Busy") }))
        yield* pool.backends.probe(gpu1)
        yield* pool.backends.drain(gpu1)
        assert.sameMembers(yield* linesOf("gpu-1", (lines) => Array.contains(lines, isDrained)), [
          isDrained,
          'comfy_backend_in_flight{backend="gpu-1"} 0',
          'comfy_backend_queue_pending{backend="gpu-1"} 0',
          'comfy_backend_queue_running{backend="gpu-1"} 1',
          'comfy_backend_vram_free_bytes{backend="gpu-1"} 20000000000',
          'comfy_host_failovers_total{from="gpu-0",to="gpu-1",reason="ComfyUnreachable"} 1',
          'comfy_host_routes_total{backend="gpu-1",procedure="GetObjectInfo",pinned="false"} 1',
          'comfy_host_routes_total{backend="gpu-1",procedure="GetSystemStats",pinned="true"} 1',
          'comfy_host_health_transitions_total{backend="gpu-1",from="Unknown",to="Healthy"} 1',
          'comfy_host_health_transitions_total{backend="gpu-1",from="Healthy",to="Draining"} 1'
        ])
        // The program's own hooks still hear of it.
        assert.deepStrictEqual(yield* pool.decisions, [
          ["GetObjectInfo", gpu0, false],
          ["GetSystemStats", gpu1, true]
        ])
        assert.deepStrictEqual(yield* pool.failovers, [["GetObjectInfo", gpu0, gpu1, "ComfyUnreachable"]])
        assert.deepStrictEqual(yield* Ref.get(taken), [gpu1, gpu1])
        assert.deepStrictEqual(yield* pool.healthChanges, [
          [gpu1, "Unknown", "Healthy"],
          [gpu1, "Healthy", "Draining"]
        ])
        yield* pool.dynamic.deregister(gpu1)
        const left = yield* linesOf("gpu-1", (lines) => !Array.contains(lines, isDrained))
        assert.isTrue(Array.every(left, (line) => String.startsWith(line, "comfy_host_")))
        assert.lengthOf(yield* linesOf("gpu-0", () => true), 5)
      }).pipe(Effect.scoped)
      const gauges = Array.filter(yield* Metric.snapshot, ({ id }) => String.startsWith(id, "comfy_backend_"))
      assert.deepStrictEqual(gauges, [])
    }).pipe(Effect.provideService(Metric.MetricRegistry, new Map()))
  )

  test.effect("say nothing more of a graphics card's memory once a backend has none", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}])
      yield* Layer.build(HostObservability.layerMetrics.pipe(Layer.provide(Layer.succeedContext(pool.context))))
      const isTold = Effect.map(Metric.snapshot, (all) =>
        Array.some(all, ({ id }) => id === HostObservability.metrics.backendVramFreeBytes.id)
      )
      yield* pool.backends.probe(gpu0)
      assert.isTrue(yield* Effect.repeat(isTold, { until: (told) => told }))
      const onProcessor = { ...FakeComfy.systemStats, devices: [processor] }
      yield* pool.reach(gpu0, { ...up, http: only("/api/system_stats", answers(onProcessor)) })
      yield* pool.backends.probe(gpu0)
      assert.isFalse(yield* Effect.repeat(isTold, { until: (told) => !told }))
    }).pipe(Effect.scoped, Effect.provideService(Metric.MetricRegistry, new Map()))
  )
})

import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Metric,
  MutableRef,
  Redacted,
  Ref,
  Scope,
  Stream,
  String
} from "effect"
import { FetchHttpClient, Headers, HttpClient, HttpClientError, HttpRouter, HttpServer } from "effect/http"
import { CircuitBreaker, RateLimiter } from "effect/persistence"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema, RpcGuards } from "../../src/index.ts"
import { ClusterClient, HostObservability, MultiHost } from "../../src/host/index.ts"
import { ComfyBackends, ComfyRouter, PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"
import { internalsOf } from "../../src/pool/internal/backendInternals.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const workflow = (classType = "KSampler") => ({
  "1": { class_type: classType, inputs: {} },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
})

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    connection: Context.get(context, ComfyConnection.ComfyConnection)
  }))
)

const serverBaseUrl = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  return "port" in address
    ? new URL(`http://127.0.0.1:${address.port}`)
    : yield* Effect.die("test server must listen on TCP")
})

layer(PlatformLayer)("Phase 4: dynamic pools, rate limiting, metrics/Prometheus, and capability routing", (it) => {
  it.effect("ComfyBackends.layerDynamic registers, updates, and deregisters GPUs without dropping active streams", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const dynamicPool = ComfyBackends.layerDynamic({}, { healthCheckInterval: false })
      const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
        disableListenLog: true,
        disableLogger: true
      }).pipe(Layer.provideMerge(dynamicPool), Layer.provideMerge(nodeHttpServer))

      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const rpcUrl = `ws://${baseUrl.host}/rpc`
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const dynamic = Context.get(ctx, ComfyBackends.DynamicComfyBackends)

      const clientCtx = yield* Layer.build(ClusterClient.layerRemote({ url: rpcUrl, token: FakeComfy.token }))
      const client = Context.get(clientCtx, ClusterClient.ClusterClient)

      // Empty pool fails with EmptyPool.
      const emptyErr = yield* Effect.flip(client("GetObjectInfo", {}))
      assert.instanceOf(emptyErr, PoolError.NoAvailableBackend)
      assert.isTrue(PoolError.NoBackendReason.guards.EmptyPool(emptyErr.reason))

      // Register gpu-0 dynamically and start a Busy stream on it.
      yield* dynamic.register(gpu0, { connection: { baseUrl: a.connection.baseUrl } })
      const queuedOn0 = yield* Deferred.make<void>()
      const busyFiber = yield* client("Run", { workflow: workflow("Busy") }).pipe(
        Stream.tap((ev) =>
          ComfySchema.RunEvent.guards.Queued(ev)
            ? Deferred.succeed(queuedOn0, undefined).pipe(Effect.asVoid)
            : Effect.void
        ),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* Deferred.await(queuedOn0)

      // Register gpu-1 and deregister gpu-0 while gpu-0's Busy stream is still running!
      yield* dynamic.register(gpu1, { connection: { baseUrl: b.connection.baseUrl }, weight: 2 })
      yield* dynamic.deregister(gpu0)

      // Pool now only lists gpu-1, and new calls route cleanly to gpu-1.
      assert.deepStrictEqual(yield* backends.ids, [gpu1])
      yield* client("GetSystemStats")

      // Update gpu-1's weight/tags dynamically.
      const tagFast = PoolSchema.BackendTag.make("fast")
      yield* dynamic.update(gpu1, { connection: { baseUrl: b.connection.baseUrl }, weight: 4, tags: [tagFast] })
      const snap1 = yield* backends.snapshot(gpu1)
      assert.strictEqual(snap1.weight, 4)
      assert.deepStrictEqual(snap1.tags, [tagFast])

      // Releasing gpu-0 lets its in-flight Busy stream finish cleanly despite deregistration!
      yield* a.fake.release
      const busyEvents = yield* Fiber.join(busyFiber)
      assert.isTrue(Array.some(busyEvents, (ev) => ComfySchema.RunEvent.guards.Succeeded(ev)))

      // Deregistering, draining, undraining, or invalidating an unknown backend all fail with UnknownBackend.
      const missing = yield* Effect.flip(dynamic.deregister(gpu0))
      assert.instanceOf(missing, PoolError.UnknownBackend)
      assert.instanceOf(yield* Effect.flip(backends.drain(gpu0)), PoolError.UnknownBackend)
      assert.instanceOf(yield* Effect.flip(backends.undrain(gpu0)), PoolError.UnknownBackend)
      assert.instanceOf(yield* Effect.flip(backends.invalidate(gpu0)), PoolError.UnknownBackend)
    }).pipe(Effect.scoped)
  )

  it.effect("RpcGuards.layerRateLimit fails with typed RateLimited on ClusterClient and HTTP 429 on ComfyClient", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const hostLayer = HttpRouter.serve(
        MultiHost.layer({ token: FakeComfy.token }).pipe(
          Layer.provide(
            RpcGuards.layerRateLimit({
              limit: 2,
              window: "1 minute",
              procedures: ["QueuePrompt"]
            })
          )
        ),
        { disableListenLog: true, disableLogger: true }
      ).pipe(
        Layer.provide(
          ComfyBackends.layer(
            { "gpu-0": { connection: { baseUrl: a.connection.baseUrl } } },
            { healthCheckInterval: false }
          )
        ),
        Layer.provideMerge(nodeHttpServer)
      )

      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const rpcUrl = `ws://${baseUrl.host}/rpc`

      const cluster = Context.get(
        yield* Layer.build(ClusterClient.layerRemote({ url: rpcUrl, token: FakeComfy.token })),
        ClusterClient.ClusterClient
      )
      const comfy = Context.get(
        yield* Layer.build(ClusterClient.layerComfyClient({ url: rpcUrl, token: FakeComfy.token })),
        ComfyClient.ComfyClient
      )

      // First 2 QueuePrompt calls succeed.
      yield* cluster("QueuePrompt", { workflow: workflow() })
      yield* cluster("QueuePrompt", { workflow: workflow() })

      // 3rd call hits RpcGuards.RateLimited on ClusterClient.
      const limited = yield* Effect.flip(cluster("QueuePrompt", { workflow: workflow() }))
      assert.instanceOf(limited, RpcGuards.RateLimited)
      assert.isTrue(limited.retryAfterMs !== undefined && limited.retryAfterMs >= 0)

      // Same limit surfaces as HTTP 429 ComfyRequestError through location-transparent ComfyClient.
      const as429 = yield* Effect.flip(comfy("QueuePrompt", { workflow: workflow() }))
      assert.instanceOf(as429, ComfyError.ComfyRequestError)
      assert.strictEqual(as429.status, 429)

      // Unlisted procedure (GetSystemStats) is NOT rate-limited.
      yield* cluster("GetSystemStats")
    }).pipe(Effect.scoped)
  )

  it.effect("HostObservability.layerMetrics + layerPrometheus exposes Prometheus metrics without leaking URLs", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const backendsLayer = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        },
        { healthCheckInterval: false }
      ).pipe(Layer.provideMerge(HostObservability.layerMetrics))

      const routes = Layer.merge(MultiHost.layer({ token: FakeComfy.token }), HostObservability.layerPrometheus()).pipe(
        Layer.provideMerge(backendsLayer)
      )

      const ctx = yield* Layer.build(
        HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provideMerge(nodeHttpServer)
        )
      )
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const client = Context.get(
        yield* Layer.build(ClusterClient.layerRemote({ url: `ws://${baseUrl.host}/rpc`, token: FakeComfy.token })),
        ClusterClient.ClusterClient
      )

      // Drive a route decision and a health transition (drain).
      yield* client("GetObjectInfo", {})
      yield* backends.drain(gpu1)

      const http = yield* HttpClient.HttpClient
      const res = yield* http.get(`${baseUrl.origin}/metrics`)
      assert.strictEqual(res.status, 200)
      const body = yield* res.text

      assert.include(body, "comfy_host_routes_total")
      assert.include(body, "comfy_host_health_transitions_total")
      assert.include(body, "comfy_backend_healthy")
      assert.include(body, 'backend="gpu-0"')
      assert.include(body, 'backend="gpu-1"')
      // Never leak internal backend URLs, hostnames, ports, or tokens into Prometheus labels!
      assert.isFalse(String.includes(body, a.connection.baseUrl.host))
      assert.isFalse(String.includes(body, b.connection.baseUrl.host))
      assert.isFalse(String.includes(body, Redacted.value(FakeComfy.token)))
    }).pipe(Effect.scoped)
  )

  it.effect("end-to-end heterogeneous capability routing via ComfyRouter.layerCapabilityFilter", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const backendsLayer = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        },
        { healthCheckInterval: false }
      )
      const routerLayer = ComfyRouter.layerCapabilityFilter().pipe(Layer.provide(backendsLayer))
      const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }).pipe(Layer.provide(routerLayer)), {
        disableListenLog: true,
        disableLogger: true
      }).pipe(Layer.provideMerge(backendsLayer), Layer.provideMerge(nodeHttpServer))

      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const client = Context.get(
        yield* Layer.build(ClusterClient.layerRemote({ url: `ws://${baseUrl.host}/rpc`, token: FakeComfy.token })),
        ClusterClient.ClusterClient
      )

      // Populate gpu-0 with standard nodes and gpu-1 with an extra custom node class.
      yield* internalsOf(backends).reportCapabilities(gpu0, ["KSampler", "SaveImage"])
      yield* internalsOf(backends).reportCapabilities(gpu1, ["KSampler", "SaveImage", "CustomFluxNode"])

      // Workflow requiring CustomFluxNode routes exclusively to gpu-1 (verified via LocatePrompt).
      const queued = yield* client("QueuePrompt", { workflow: workflow("CustomFluxNode") })
      const control = Context.get(
        yield* Layer.build(
          ClusterClient.layerControlRemote({ url: `ws://${baseUrl.host}/rpc`, token: FakeComfy.token })
        ),
        ClusterClient.ClusterControl
      )
      const loc = yield* control("LocatePrompt", { promptId: queued.promptId })
      assert.strictEqual(loc.backendId, gpu1)

      // Workflow requiring an unavailable node class fails fast BEFORE touching any GPU.
      const missing = yield* Effect.flip(client("QueuePrompt", { workflow: workflow("NonExistentCustomNode") }))
      assert.instanceOf(missing, PoolError.NoAvailableBackend)
      assert.isTrue(PoolError.NoBackendReason.guards.NoMatchingCapabilities(missing.reason))
    }).pipe(Effect.scoped)
  )

  it.effect(
    "layerDynamic clears maxQueueDepth on update, preserves connection on metadata update, and resets circuit epoch on re-register",
    () =>
      Effect.gen(function* () {
        const a = yield* makeFakeBackend
        const b = yield* makeFakeBackend
        const baseHttp = yield* HttpClient.HttpClient
        const failA = MutableRef.make(false)
        const switchableHttp = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            MutableRef.get(failA) && String.startsWith(request.url, a.connection.baseUrl.origin)
              ? Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request, description: "simulated outage" })
                  })
                )
              : baseHttp.execute(request)
          )
        )
        const breakerLayer = ComfyBackends.layerCircuitBreaker({
          tripPolicy: CircuitBreaker.consecutive(1),
          openDuration: "1 hour"
        })
        const poolLayer = ComfyBackends.layerDynamic(
          {
            "gpu-0": { connection: { baseUrl: a.connection.baseUrl }, maxQueueDepth: 2 }
          },
          { healthCheckInterval: false }
        ).pipe(Layer.provideMerge(breakerLayer), Layer.provide(switchableHttp))

        const ctx = yield* Layer.build(poolLayer)
        const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
        const dynamic = Context.get(ctx, ComfyBackends.DynamicComfyBackends)

        // Probe once to mark gpu-0 Healthy.
        const initialSnap = yield* backends.probe(gpu0)
        assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(initialSnap.health))
        assert.strictEqual(initialSnap.maxQueueDepth, 2)

        // Metadata-only update (same connection, omitting maxQueueDepth) clears maxQueueDepth
        // WITHOUT tearing down the healthy state!
        yield* dynamic.update(gpu0, { connection: { baseUrl: a.connection.baseUrl }, weight: 3 })
        const afterMeta = yield* backends.snapshot(gpu0)
        assert.strictEqual(afterMeta.weight, 3)
        assert.strictEqual(afterMeta.maxQueueDepth, undefined)
        assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(afterMeta.health))

        // Trip gpu-0's circuit breaker via a failed probe.
        MutableRef.set(failA, true)
        const tripped = yield* backends.probe(gpu0)
        assert.strictEqual(tripped.circuit, "Open")
        assert.isTrue(PoolSchema.BackendHealth.guards.Unhealthy(tripped.health))

        // Deregistering and re-registering gpu-0 against a healthy server gets a fresh circuit epoch
        // and does NOT inherit the stale Open circuit!
        yield* dynamic.deregister(gpu0)
        yield* dynamic.register(gpu0, { connection: { baseUrl: b.connection.baseUrl } })
        const freshProbe = yield* backends.probe(gpu0)
        assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(freshProbe.health))
        assert.notStrictEqual(freshProbe.circuit, "Open")
      }).pipe(Effect.scoped)
  )

  it.effect("layerPrometheus removes stale gauges on backend deregister and on scope close", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const dynamicPool = ComfyBackends.layerDynamic(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        },
        { healthCheckInterval: false }
      )
      const routes = Layer.merge(MultiHost.layer({ token: FakeComfy.token }), HostObservability.layerPrometheus()).pipe(
        Layer.provideMerge(dynamicPool)
      )
      const scope = yield* Scope.make()
      const ctx = yield* Scope.provide(
        Layer.build(
          HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
            Layer.provideMerge(nodeHttpServer)
          )
        ),
        scope
      )
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const dynamic = Context.get(ctx, ComfyBackends.DynamicComfyBackends)
      const http = yield* HttpClient.HttpClient

      const beforeText = yield* Effect.flatMap(http.get(`${baseUrl.origin}/metrics`), (res) => res.text)
      assert.include(beforeText, 'backend="gpu-0"')
      assert.include(beforeText, 'backend="gpu-1"')

      // Deregister gpu-1 and verify all per-backend gauges for gpu-1 are removed.
      yield* dynamic.deregister(gpu1)
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      const afterText = yield* Effect.flatMap(http.get(`${baseUrl.origin}/metrics`), (res) => res.text)
      assert.include(afterText, 'backend="gpu-0"')
      assert.isFalse(String.includes(afterText, 'backend="gpu-1"'))

      // Closing the host scope removes all remaining backend gauges cleanly too.
      yield* Scope.close(scope, Exit.void)
      const remaining = yield* Metric.snapshot
      assert.isFalse(Array.some(remaining, (snap) => String.startsWith(snap.id, "comfy_backend_")))
    }).pipe(Effect.scoped, Effect.provideService(Metric.MetricRegistry, new Map()))
  )

  it.effect("layerRateLimit validates options and adopts an outer RateLimiterStore", () =>
    Effect.gen(function* () {
      const badCases = [
        RpcGuards.layerRateLimit({ limit: 0, window: "1 minute" }),
        RpcGuards.layerRateLimit({ limit: 1.5, window: "1 minute" }),
        RpcGuards.layerRateLimit({ limit: 5, window: "0 seconds" }),
        RpcGuards.layerRateLimit({ limit: 5, window: Number.POSITIVE_INFINITY })
      ]
      for (const bad of badCases) {
        const exit = yield* Effect.exit(Layer.build(bad))
        assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
        if (Exit.isFailure(exit)) {
          assert.instanceOf(Cause.squash(exit.cause), ComfyConnection.InvalidOption)
        }
      }

      // Adopts outer RateLimiterStore instead of silently replacing it with a private memory store.
      const calls = yield* Ref.make(0)
      const memCtx = yield* Layer.build(RateLimiter.layerStoreMemory)
      const memStore = Context.get(memCtx, RateLimiter.RateLimiterStore)
      const spyStore = Layer.succeed(
        RateLimiter.RateLimiterStore,
        RateLimiter.RateLimiterStore.of({
          ...memStore,
          tokenBucket: (opts) =>
            Effect.andThen(
              Ref.update(calls, (n) => n + 1),
              memStore.tokenBucket(opts)
            )
        })
      )
      class PingRpcs extends RpcGroup.make(Rpc.make("QueuePrompt")).middleware(RpcGuards.RateLimit) {}
      const rlCtx = yield* Layer.build(
        Layer.merge(
          PingRpcs.toLayer({ QueuePrompt: () => Effect.void }),
          RpcGuards.layerRateLimit({ limit: 5, window: "1 minute" }).pipe(Layer.provide(spyStore))
        )
      )
      const ping = yield* Effect.provide(RpcTest.makeClient(PingRpcs, { flatten: true }), rlCtx)
      yield* ping("QueuePrompt", undefined, { headers: Headers.empty })
      assert.strictEqual(yield* Ref.get(calls), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("probeCapabilities keeps /object_info failures outside the health CircuitBreaker", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const baseHttp = yield* HttpClient.HttpClient
      const failObjectInfoHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          String.includes(request.url, "/api/object_info")
            ? Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "object_info timeout" })
                })
              )
            : baseHttp.execute(request)
        )
      )
      const breakerLayer = ComfyBackends.layerCircuitBreaker({
        tripPolicy: CircuitBreaker.consecutive(1),
        openDuration: "1 hour"
      })
      const ctx = yield* Layer.build(
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: a.connection.baseUrl } } },
          { healthCheckInterval: false, probeCapabilities: true }
        ).pipe(Layer.provide(breakerLayer), Layer.provide(failObjectInfoHttp))
      )
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const snap = yield* backends.probe(gpu0)
      assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(snap.health))
      assert.notStrictEqual(snap.circuit, "Open")

      // Explicit refreshCapabilities also bypasses the health CircuitBreaker.
      const refreshErr = yield* Effect.flip(backends.refreshCapabilities(gpu0))
      assert.instanceOf(refreshErr, ComfyError.ComfyRequestError)
      const afterRefresh = yield* backends.snapshot(gpu0)
      assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(afterRefresh.health))
      assert.notStrictEqual(afterRefresh.circuit, "Open")
    }).pipe(Effect.scoped)
  )

  it.effect("PoolRouting.withAffinity forwards x-comfy-affinity on both Effect and Stream calls", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const seenAffinity = yield* Ref.make<ReadonlyArray<string>>([])
      const recordingRouter = Layer.effect(
        ComfyRouter.ComfyRouter,
        Effect.gen(function* () {
          const baseCtx = yield* Layer.build(ComfyRouter.layerConsistentHash())
          const base = Context.get(baseCtx, ComfyRouter.ComfyRouter)
          return ComfyRouter.ComfyRouter.of({
            route: (req, candidates) => {
              const key = req.affinityKey
              return Effect.andThen(
                key === undefined ? Effect.void : Ref.update(seenAffinity, (prev) => [...prev, key]),
                base.route(req, candidates)
              )
            }
          })
        })
      )
      const backendsLayer = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        },
        { healthCheckInterval: false }
      )
      const hostLayer = HttpRouter.serve(
        MultiHost.layer({ token: FakeComfy.token }).pipe(Layer.provide(recordingRouter)),
        { disableListenLog: true, disableLogger: true }
      ).pipe(Layer.provideMerge(backendsLayer), Layer.provideMerge(nodeHttpServer))

      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const rpcUrl = `ws://${baseUrl.host}/rpc`
      const comfy = Context.get(
        yield* Layer.build(ClusterClient.layerComfyClient({ url: rpcUrl, token: FakeComfy.token })),
        ComfyClient.ComfyClient
      )

      // Data-first Effect, data-last Effect, and Stream calls all propagate x-comfy-affinity.
      yield* PoolRouting.withAffinity(comfy("QueuePrompt", { workflow: workflow() }), "ckpt:unary")
      yield* comfy("GetObjectInfo", {}).pipe(PoolRouting.withAffinity("ckpt:piped"))
      const runEvents = yield* PoolRouting.withAffinity(comfy("Run", { workflow: workflow() }), "ckpt:stream").pipe(
        Stream.runCollect
      )
      assert.isTrue(Array.some(runEvents, (ev) => ComfySchema.RunEvent.guards.Succeeded(ev)))
      assert.deepStrictEqual(yield* Ref.get(seenAffinity), ["ckpt:unary", "ckpt:piped", "ckpt:stream"])
    }).pipe(Effect.scoped)
  )
})

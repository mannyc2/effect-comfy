import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Formatter,
  Layer,
  Option,
  Record,
  Redacted,
  Schedule,
  Schema,
  Stream,
  String
} from "effect"
import { FetchHttpClient, Headers, HttpClient, HttpClientError, HttpRouter, HttpServer } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyEvents, ComfySchema, RpcGuards } from "../../src/index.ts"
import { ClusterClient, HostSchema, MultiHost } from "../../src/host/index.ts"
import { ComfyBackends, PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer, refusedAddress } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const refusingOriginHttpClient = (origin: string) =>
  Effect.map(HttpClient.HttpClient, (base) =>
    HttpClient.make((request) =>
      String.startsWith(request.url, origin)
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                description: `connect ECONNREFUSED ${refusedAddress}`
              })
            })
          )
        : base.execute(request)
    )
  )

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")
const adminToken = Redacted.make("admin-s3cret")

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

const startHost = (
  specs: Readonly<Record<string, ComfyBackends.BackendSpec>>,
  options?: {
    readonly host?: Partial<MultiHost.Options>
    readonly pool?: ComfyBackends.PoolOptions
    readonly breaker?: Layer.Layer<CircuitBreaker.CircuitBreaker>
  }
) =>
  Effect.gen(function* () {
    const baseBackends = ComfyBackends.layer(specs, { healthCheckInterval: false, ...options?.pool })
    const backendsLayer =
      options?.breaker === undefined ? baseBackends : baseBackends.pipe(Layer.provideMerge(options.breaker))
    const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token, ...options?.host }), {
      disableListenLog: true,
      disableLogger: true
    }).pipe(Layer.provideMerge(backendsLayer), Layer.provideMerge(nodeHttpServer))
    const ctx = yield* Layer.build(hostLayer)
    const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
    const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
    const rpcUrl = `ws://${baseUrl.host}${options?.host?.path ?? "/rpc"}`
    return { baseUrl, rpcUrl, backends }
  })

const makeControl = (url: string, token: Redacted.Redacted = FakeComfy.token) =>
  Layer.build(ClusterClient.layerControlRemote({ url, token })).pipe(
    Effect.map((ctx) => Context.get(ctx, ClusterClient.ClusterControl))
  )

const makeClient = (url: string, token: Redacted.Redacted = FakeComfy.token) =>
  Layer.build(ClusterClient.layerRemote({ url, token })).pipe(
    Effect.map((ctx) => Context.get(ctx, ClusterClient.ClusterClient))
  )

// The first message a custom node sent.
const firstOther = <E, R>(events: Stream.Stream<ComfyEvents.ServerEvent, E, R>) =>
  Stream.runHead(Stream.filter(events, (event) => ComfyEvents.ServerEvent.guards.Other(event)))

layer(PlatformLayer)("ClusterRpcs and health endpoints", (it) => {
  it.effect("ListBackends and WatchBackends stream live snapshots without leaking backend URLs", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const host = yield* startHost({
        "gpu-0": { connection: { baseUrl: a.connection.baseUrl }, weight: 2 },
        "gpu-1": { connection: { baseUrl: b.connection.baseUrl }, weight: 1 }
      })
      const control = yield* makeControl(host.rpcUrl)

      const snapshots = yield* control("ListBackends", undefined)
      assert.deepStrictEqual(
        Array.map(snapshots, (s) => s.id),
        [gpu0, gpu1]
      )
      const serialized = Formatter.format(snapshots)
      assert.isFalse(String.includes(serialized, a.connection.baseUrl.host))
      assert.isFalse(String.includes(serialized, b.connection.baseUrl.host))

      // WatchBackends emits initial snapshot, then updates when gpu-1 is drained.
      const sawDrained = yield* Deferred.make<ReadonlyArray<PoolSchema.BackendSnapshot>>()
      const watcher = yield* control("WatchBackends", undefined).pipe(
        Stream.runForEach((list) => {
          const second = Array.findFirst(list, (item) => item.id === gpu1)
          return Option.exists(second, (item) => PoolSchema.BackendHealth.guards.Draining(item.health))
            ? Deferred.succeed(sawDrained, list).pipe(Effect.asVoid)
            : Effect.void
        }),
        Effect.forkScoped
      )

      yield* control("DrainBackend", { backendId: gpu1 })
      const updated = yield* Deferred.await(sawDrained)
      yield* Fiber.interrupt(watcher)
      const drainedSnap = Array.findFirst(updated, (item) => item.id === gpu1)
      assert.isTrue(Option.exists(drainedSnap, (item) => PoolSchema.BackendHealth.guards.Draining(item.health)))

      yield* control("UndrainBackend", { backendId: gpu1 })
      const afterUndrain = yield* control("ListBackends", undefined)
      const recovered = Array.findFirst(afterUndrain, (item) => item.id === gpu1)
      assert.isTrue(Option.exists(recovered, (item) => !PoolSchema.BackendHealth.guards.Draining(item.health)))
    }).pipe(Effect.scoped)
  )

  it.effect("drops a traceback a custom node sends from Events, pooled and pinned, and from ClusterEvents", () =>
    Effect.gen(function* () {
      const { connection, fake } = yield* makeFakeBackend
      const host = yield* startHost({ "gpu-0": { connection: { baseUrl: connection.baseUrl } } })
      const pooled = yield* makeClient(host.rpcUrl)
      const pinned = Context.get(
        yield* Layer.build(
          ComfyClient.layerRemote({
            url: `ws://${host.baseUrl.host}/backends/gpu-0/rpc`,
            token: FakeComfy.token
          })
        ),
        ComfyClient.ComfyClient
      )
      const control = yield* makeControl(host.rpcUrl)
      const traceback = ['  File "/home/alice/ComfyUI/custom_nodes/x.py", line 3, in run\n']
      yield* Effect.forkScoped(
        Effect.repeat(fake.send("x.failed", { error: "boom", traceback }), Schedule.spaced("20 millis")).pipe(
          TestClock.withLive
        )
      )
      const expected = Option.some(
        ComfyEvents.ServerEvent.cases.Other.make({ type: "x.failed", data: { error: "boom" } })
      )
      assert.deepStrictEqual(yield* firstOther(pooled("Events", {})), expected)
      assert.deepStrictEqual(yield* firstOther(pinned("Events", {})), expected)
      assert.deepStrictEqual(
        yield* firstOther(Stream.map(control("ClusterEvents", {}), ({ event }) => event)),
        expected
      )
    }).pipe(Effect.scoped)
  )

  it.effect(
    "GetClusterQueue, ClusterQueueStatus, GetClusterHistory, LocatePrompt, and ClusterEvents attribute backends",
    () =>
      Effect.gen(function* () {
        const a = yield* makeFakeBackend
        const b = yield* makeFakeBackend
        const host = yield* startHost({
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
        })
        const client = yield* makeClient(host.rpcUrl)
        const control = yield* makeControl(host.rpcUrl)

        // Subscribe to ClusterEvents before running on gpu-1 while idle.
        const eventSawGpu1 = yield* Deferred.make<HostSchema.ClusterEvent>()
        const eventFiber = yield* control("ClusterEvents", {}).pipe(
          Stream.runForEach((item) =>
            item.backendId === gpu1 ? Deferred.succeed(eventSawGpu1, item).pipe(Effect.asVoid) : Effect.void
          ),
          Effect.forkScoped
        )

        // Queue one Busy prompt pinned to gpu-0 (held running until released) and run one on gpu-1 (finishes immediately).
        const queuedA = yield* client("QueuePrompt", { workflow: workflow("Busy") }).pipe(PoolRouting.withBackend(gpu0))
        const runB = yield* client("Run", { workflow: workflow() }).pipe(
          PoolRouting.withBackend(gpu1),
          Stream.runCollect
        )
        const queuedB = Array.findFirst(runB, (ev) => ComfySchema.RunEvent.guards.Queued(ev))
        assert.isTrue(Option.isSome(queuedB))
        const promptIdB = Option.getOrThrow(queuedB).promptId

        // Wait until ClusterEvents observed an event from gpu-1.
        const observedEvent = yield* Deferred.await(eventSawGpu1)
        assert.strictEqual(observedEvent.backendId, gpu1)
        yield* Fiber.interrupt(eventFiber)

        // GetClusterQueue attributes queuedA to gpu-0.
        const queueEntries = yield* control("GetClusterQueue", undefined)
        const entryA = Array.findFirst(queueEntries, (entry) => entry.promptId === queuedA.promptId)
        assert.isTrue(Option.isSome(entryA))
        assert.strictEqual(Option.getOrThrow(entryA).backendId, gpu0)

        // LocatePrompt finds queuedA as running/pending on gpu-0 and promptIdB as finished on gpu-1.
        const locA = yield* control("LocatePrompt", { promptId: queuedA.promptId })
        assert.strictEqual(locA.backendId, gpu0)
        assert.isTrue(locA.place === "running" || locA.place === "pending")

        const locB = yield* control("LocatePrompt", { promptId: promptIdB })
        assert.deepStrictEqual(locB, { backendId: gpu1, place: "finished" })

        const missing = yield* Effect.flip(
          control("LocatePrompt", { promptId: ComfySchema.PromptId.make("missing-prompt-id") })
        )
        assert.instanceOf(missing, ComfyError.PromptNotFound)

        // Release gpu-0 so it finishes cleanly.
        yield* a.fake.release

        // ClusterQueueStatus streams attributed queue snapshots.
        const statusSnap = yield* control("ClusterQueueStatus", undefined).pipe(Stream.take(1), Stream.runCollect)
        assert.strictEqual(statusSnap.length, 1)

        // GetClusterHistory returns attributed entries and filters by backendId / promptId.
        const byPrompt = yield* control("GetClusterHistory", { promptId: promptIdB })
        assert.strictEqual(byPrompt.length, 1)
        assert.strictEqual(byPrompt[0]?.backendId, gpu1)

        const byBackend = yield* control("GetClusterHistory", { backendId: gpu1 })
        assert.isTrue(Array.some(byBackend, (item) => item.entry.promptId === promptIdB && item.backendId === gpu1))

        const badBackend = yield* Effect.flip(
          control("GetClusterHistory", { backendId: PoolSchema.BackendId.make("ghost") })
        )
        assert.instanceOf(badBackend, PoolError.UnknownBackend)
      }).pipe(Effect.scoped)
  )

  it.effect("GetClusterSystemStats reports Unavailable for offline GPUs without failing or leaking URLs", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const deadUrl = new URL(`http://${refusedAddress}`)
      const host = yield* startHost({
        "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: deadUrl } }
      }).pipe(Effect.provideService(HttpClient.HttpClient, yield* refusingOriginHttpClient(deadUrl.origin)))

      const control = yield* makeControl(host.rpcUrl)
      const statsMap = yield* control("GetClusterSystemStats", undefined)

      const ok0 = Record.get(statsMap, gpu0)
      const dead1 = Record.get(statsMap, gpu1)
      assert.isTrue(Option.exists(ok0, (res) => HostSchema.BackendStatsResult.guards.Ok(res)))
      assert.isTrue(Option.exists(dead1, (res) => HostSchema.BackendStatsResult.guards.Unavailable(res)))

      const serialized = Formatter.format(statsMap)
      assert.isFalse(String.includes(serialized, deadUrl.host))
      assert.isFalse(String.includes(serialized, a.connection.baseUrl.host))
    }).pipe(Effect.scoped)
  )

  it.effect("separate cluster.adminToken gates admin mutations while regular token still reads telemetry", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const host = yield* startHost(
        { "gpu-0": { connection: { baseUrl: a.connection.baseUrl } } },
        { host: { cluster: { adminToken } } }
      )

      const userControl = yield* makeControl(host.rpcUrl, FakeComfy.token)
      const adminControl = yield* makeControl(host.rpcUrl, adminToken)

      // Regular token reads telemetry fine.
      const list = yield* userControl("ListBackends", undefined)
      assert.strictEqual(list.length, 1)

      // Regular token is rejected with Unauthorized on admin RPCs.
      const deniedDrain = yield* Effect.flip(userControl("DrainBackend", { backendId: gpu0 }))
      assert.instanceOf(deniedDrain, RpcGuards.Unauthorized)
      const deniedReset = yield* Effect.flip(userControl("ResetCircuit", { backendId: gpu0 }))
      assert.instanceOf(deniedReset, RpcGuards.Unauthorized)

      // Admin token succeeds on BOTH read telemetry and admin mutations.
      const adminList = yield* adminControl("ListBackends", undefined)
      assert.strictEqual(adminList.length, 1)
      yield* adminControl("DrainBackend", { backendId: gpu0 })
      const drained = yield* host.backends.snapshot(gpu0)
      assert.isTrue(PoolSchema.BackendHealth.guards.Draining(drained.health))
      yield* adminControl("UndrainBackend", { backendId: gpu0 })
    }).pipe(Effect.scoped)
  )

  it.effect("ResetCircuit immediately closes a tripped circuit without waiting for openDuration", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const deadUrl = new URL(`http://${refusedAddress}`)
      const host = yield* startHost(
        {
          "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: deadUrl } }
        },
        {
          breaker: ComfyBackends.layerCircuitBreaker({
            tripPolicy: CircuitBreaker.consecutive(2),
            openDuration: Duration.seconds(60)
          })
        }
      ).pipe(Effect.provideService(HttpClient.HttpClient, yield* refusingOriginHttpClient(deadUrl.origin)))

      const client = yield* makeClient(host.rpcUrl)
      const control = yield* makeControl(host.rpcUrl)

      // Trip gpu-1's circuit with 2 consecutive transport failures.
      for (let i = 0; i < 2; i++) {
        yield* Effect.flip(client("GetSystemStats", undefined).pipe(PoolRouting.withBackend(gpu1)))
      }
      const openSnap = yield* host.backends.changes.pipe(
        Stream.filter((list) =>
          Option.exists(
            Array.findFirst(list, (item) => item.id === gpu1),
            (item) => item.circuit === "Open"
          )
        ),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(openSnap))

      // Calling gpu-1 now fails fast with NoAvailableBackend (CircuitOpen).
      const fastFail = yield* Effect.flip(client("GetSystemStats", undefined).pipe(PoolRouting.withBackend(gpu1)))
      assert.instanceOf(fastFail, PoolError.NoAvailableBackend)

      // ResetCircuit bumps the epoch and closes the circuit immediately.
      yield* control("ResetCircuit", { backendId: gpu1 })
      const resetSnap = yield* host.backends.snapshot(gpu1)
      assert.strictEqual(resetSnap.circuit, "Closed")
      assert.isFalse(PoolSchema.BackendHealth.guards.Unhealthy(resetSnap.health))

      // Advancing past the old openDuration must NOT overwrite Closed with HalfOpen!
      yield* TestClock.adjust(Duration.seconds(65))
      const afterOldTimer = yield* host.backends.snapshot(gpu1)
      assert.strictEqual(afterOldTimer.circuit, "Closed")

      // Unknown backend fails with UnknownBackend.
      const unknownReset = yield* Effect.flip(
        control("ResetCircuit", { backendId: PoolSchema.BackendId.make("missing") })
      )
      assert.instanceOf(unknownReset, PoolError.UnknownBackend)
    }).pipe(Effect.scoped)
  )

  it.effect("GET /healthz and GET /readyz return opaque counts and RFC 9457 ProblemDetails when unready", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const host = yield* startHost({
        "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
      })
      const http = yield* HttpClient.HttpClient

      // Unauthenticated GET /healthz -> 200 OK with Cache-Control: no-store
      const healthRes = yield* http.get(`${host.baseUrl.origin}/healthz`)
      assert.strictEqual(healthRes.status, 200)
      assert.strictEqual(Option.getOrUndefined(Headers.get(healthRes.headers, "cache-control")), "no-store")
      const healthText = yield* healthRes.text
      const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
      assert.deepStrictEqual(yield* decodeUnknownJson(healthText), { status: "ok", backends: 2 })
      assert.isFalse(String.includes(healthText, a.connection.baseUrl.host))

      // Unauthenticated GET /readyz -> 200 OK with ready: 2, total: 2 and Cache-Control: no-store
      const readyRes = yield* http.get(`${host.baseUrl.origin}/readyz`)
      assert.strictEqual(readyRes.status, 200)
      assert.strictEqual(Option.getOrUndefined(Headers.get(readyRes.headers, "cache-control")), "no-store")
      assert.deepStrictEqual(yield* readyRes.json, { status: "ready", ready: 2, total: 2 })

      // Drain one backend -> still 200 OK with ready: 1, total: 2
      yield* host.backends.drain(gpu0)
      const partialRes = yield* http.get(`${host.baseUrl.origin}/readyz`)
      assert.strictEqual(partialRes.status, 200)
      assert.deepStrictEqual(yield* partialRes.json, { status: "ready", ready: 1, total: 2 })

      // Drain both -> 503 application/problem+json with Cache-Control: no-store and zero URL/token leakage
      yield* host.backends.drain(gpu1)
      const unreadyRes = yield* http.get(`${host.baseUrl.origin}/readyz`)
      assert.strictEqual(unreadyRes.status, 503)
      assert.strictEqual(Option.getOrUndefined(Headers.get(unreadyRes.headers, "cache-control")), "no-store")
      const contentType = Option.getOrElse(Headers.get(unreadyRes.headers, "content-type"), () => "")
      assert.include(contentType, "application/problem+json")
      const problemText = yield* unreadyRes.text
      const ProblemSchema = Schema.fromJsonString(
        Schema.Struct({ status: Schema.Int, ready: Schema.Int, total: Schema.Int })
      )
      const problem = yield* Schema.decodeEffect(ProblemSchema)(problemText)
      assert.strictEqual(problem.status, 503)
      assert.strictEqual(problem.ready, 0)
      assert.strictEqual(problem.total, 2)
      assert.isFalse(String.includes(problemText, a.connection.baseUrl.host))
      assert.isFalse(String.includes(problemText, b.connection.baseUrl.host))
      assert.isFalse(String.includes(problemText, Redacted.value(FakeComfy.token)))
    }).pipe(Effect.scoped)
  )

  it.effect("healthEndpoints: false disables /healthz and /readyz", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const host = yield* startHost(
        { "gpu-0": { connection: { baseUrl: a.connection.baseUrl } } },
        { host: { healthEndpoints: false } }
      )
      const http = yield* HttpClient.HttpClient
      const healthRes = yield* http.get(`${host.baseUrl.origin}/healthz`)
      const readyRes = yield* http.get(`${host.baseUrl.origin}/readyz`)
      assert.strictEqual(healthRes.status, 404)
      assert.strictEqual(readyRes.status, 404)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "LocatePrompt, GetClusterQueue, and GetClusterHistory fail with ComfyRequestError when all circuits are Open",
    () =>
      Effect.gen(function* () {
        const deadUrl = new URL(`http://${refusedAddress}`)
        const host = yield* startHost(
          {
            "gpu-0": { connection: { baseUrl: deadUrl } },
            "gpu-1": { connection: { baseUrl: deadUrl } }
          },
          {
            breaker: ComfyBackends.layerCircuitBreaker({
              tripPolicy: CircuitBreaker.consecutive(1),
              openDuration: Duration.seconds(60)
            })
          }
        ).pipe(Effect.provideService(HttpClient.HttpClient, yield* refusingOriginHttpClient(deadUrl.origin)))

        yield* host.backends.probe(gpu0)
        yield* host.backends.probe(gpu1)
        assert.strictEqual((yield* host.backends.snapshot(gpu0)).circuit, "Open")
        assert.strictEqual((yield* host.backends.snapshot(gpu1)).circuit, "Open")

        const control = yield* makeControl(host.rpcUrl)
        const pid = yield* ComfySchema.randomPromptId

        const locErr = yield* Effect.flip(control("LocatePrompt", { promptId: pid }))
        assert.instanceOf(locErr, ComfyError.ComfyRequestError)

        const queueErr = yield* Effect.flip(control("GetClusterQueue", undefined))
        assert.instanceOf(queueErr, ComfyError.ComfyRequestError)

        const histErr = yield* Effect.flip(control("GetClusterHistory", {}))
        assert.instanceOf(histErr, ComfyError.ComfyRequestError)
      }).pipe(Effect.scoped)
  )

  it.effect("ClusterClient.layerControl inspects and drains a ComfyBackends pool in-process", () =>
    Effect.gen(function* () {
      const a = yield* makeFakeBackend
      const b = yield* makeFakeBackend
      const ctx = yield* Layer.build(
        ClusterClient.layerControl.pipe(
          Layer.provide(
            ComfyBackends.layer(
              {
                "gpu-0": { connection: { baseUrl: a.connection.baseUrl } },
                "gpu-1": { connection: { baseUrl: b.connection.baseUrl } }
              },
              { healthCheckInterval: false }
            )
          )
        )
      )
      const control = Context.get(ctx, ClusterClient.ClusterControl)
      const initial = yield* control("ListBackends", undefined)
      assert.deepStrictEqual(
        Array.map(initial, (snap) => snap.id),
        [gpu0, gpu1]
      )
      yield* control("DrainBackend", { backendId: gpu0 })
      const drained = yield* control("ListBackends", undefined)
      assert.isTrue(
        Array.some(drained, (snap) => snap.id === gpu0 && PoolSchema.BackendHealth.guards.Draining(snap.health))
      )
    }).pipe(Effect.scoped)
  )
})

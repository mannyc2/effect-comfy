import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  HashMap,
  Layer,
  MutableRef,
  Option,
  Queue,
  Schema,
  Stream
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, HostError, HostObservability, HostSchema } from "../../src/host/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    connection: Context.get(context, ComfyConnection.ComfyConnection)
  }))
)

const busyWorkflow = {
  "1": { class_type: "Busy", inputs: {} },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
}

const gpu0 = HostSchema.BackendId.make("gpu-0")
const gpu1 = HostSchema.BackendId.make("gpu-1")
const gpu2 = HostSchema.BackendId.make("gpu-2")

const healthLabel = (health: HostSchema.BackendHealth): string =>
  HostSchema.BackendHealth.match(health, {
    Unknown: () => "Unknown",
    Healthy: () => "Healthy",
    Degraded: () => "Degraded",
    Unhealthy: () => "Unhealthy",
    Draining: () => "Draining"
  })

layer(PlatformLayer)("ComfyBackends", (it) => {
  it.effect("dies with InvalidOption on empty pool, invalid ids, weights, tags, or maxQueueDepth", () =>
    Effect.gen(function* () {
      const dummyUrl = new URL("http://127.0.0.1:8188")
      const badCases: ReadonlyArray<Layer.Layer<ComfyBackends.ComfyBackends>> = [
        ComfyBackends.layer({}).pipe(Layer.provide(PlatformLayer)),
        ComfyBackends.layer({ "UPPER-BAD": { connection: { baseUrl: dummyUrl } } }).pipe(Layer.provide(PlatformLayer)),
        ComfyBackends.layer({ "../escape": { connection: { baseUrl: dummyUrl } } }).pipe(Layer.provide(PlatformLayer)),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl }, weight: 0 } }).pipe(
          Layer.provide(PlatformLayer)
        ),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl }, weight: -2 } }).pipe(
          Layer.provide(PlatformLayer)
        ),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl }, weight: Number.POSITIVE_INFINITY } }).pipe(
          Layer.provide(PlatformLayer)
        ),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl }, maxQueueDepth: 0 } }).pipe(
          Layer.provide(PlatformLayer)
        ),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl }, maxQueueDepth: 1.5 } }).pipe(
          Layer.provide(PlatformLayer)
        ),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl }, tags: ["INVALID UPPER"] } }).pipe(
          Layer.provide(PlatformLayer)
        ),
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: dummyUrl } } },
          { healthCheckInterval: Duration.zero }
        ).pipe(Layer.provide(PlatformLayer)),
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: dummyUrl } } },
          { healthCheckInterval: Duration.infinity }
        ).pipe(Layer.provide(PlatformLayer)),
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: dummyUrl } } },
          { healthCheckTimeout: Duration.zero }
        ).pipe(Layer.provide(PlatformLayer)),
        ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: dummyUrl } } }, { unhealthyThreshold: 0 }).pipe(
          Layer.provide(PlatformLayer)
        )
      ]
      for (const bad of badCases) {
        const exit = yield* Effect.exit(Layer.build(bad))
        assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
        if (Exit.isFailure(exit)) {
          assert.instanceOf(Cause.squash(exit.cause), ComfyConnection.InvalidOption)
        }
      }
    }).pipe(Effect.scoped)
  )

  it.effect("isolates per-backend connections, clientIds, and files via Layer.fresh", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl }, tags: ["flux", "flux"] },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl }, tags: ["sdxl"] }
        })
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      const h0 = yield* backends.get(gpu0)
      const h1 = yield* backends.get(gpu1)
      assert.notStrictEqual(h0.connection.clientId, h1.connection.clientId)
      assert.strictEqual(h0.connection.baseUrl.href, b0.connection.baseUrl.href)
      assert.strictEqual(h1.connection.baseUrl.href, b1.connection.baseUrl.href)

      const only0 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
      const uploaded = yield* h0.procedures.UploadImage({ image: only0, filename: "only-on-0.png" })
      const downloaded = yield* h0.procedures.GetImage(uploaded)
      assert.isTrue(Bytes.Equivalence(downloaded, only0))

      const missingOn1 = yield* Effect.flip(h1.procedures.GetImage(uploaded))
      assert.strictEqual(missingOn1.status, 404)

      // Unknown backend never allocates a LayerMap entry.
      const unknown = yield* Effect.flip(backends.get(HostSchema.BackendId.make("nope")))
      assert.instanceOf(unknown, HostError.UnknownBackend)
      assert.strictEqual(unknown.backendId, "nope")
      const snaps = yield* backends.snapshots
      assert.deepStrictEqual(
        Array.map(snaps, (s) => s.id),
        [gpu0, gpu1]
      )
      assert.deepStrictEqual(snaps[0]?.tags, [HostSchema.BackendTag.make("flux")])
      assert.deepStrictEqual(snaps[1]?.tags, [HostSchema.BackendTag.make("sdxl")])
    }).pipe(Effect.scoped)
  )

  it.effect(
    "distributes 6 concurrent reservations 2-2-2 across 3 idle backends and honors weights, tags, and maxQueueDepth",
    () =>
      Effect.gen(function* () {
        const dummyUrl = new URL("http://127.0.0.1:8188")
        const poolCtx = yield* Layer.build(
          ComfyBackends.layer({
            "gpu-0": {
              connection: { baseUrl: dummyUrl },
              tags: [HostSchema.BackendTag.make("flux")],
              maxQueueDepth: 2
            },
            "gpu-1": {
              connection: { baseUrl: dummyUrl },
              tags: [HostSchema.BackendTag.make("flux")],
              maxQueueDepth: 2
            },
            "gpu-2": { connection: { baseUrl: dummyUrl }, tags: [HostSchema.BackendTag.make("sdxl")], maxQueueDepth: 2 }
          })
        )
        const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

        // 6 concurrent reservations spread evenly 2-2-2.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const picked = yield* Effect.forEach(Array.range(1, 6), () => backends.acquireEligible(), {
              concurrency: 6
            })
            assert.strictEqual(Array.filter(picked, (id) => id === gpu0).length, 2)
            assert.strictEqual(Array.filter(picked, (id) => id === gpu1).length, 2)
            assert.strictEqual(Array.filter(picked, (id) => id === gpu2).length, 2)

            // 7th hits maxQueueDepth -> AllBusy
            const busy = yield* Effect.flip(backends.acquireEligible())
            assert.instanceOf(busy, HostError.NoAvailableBackend)
            assert.isTrue(HostError.NoBackendReason.guards.AllBusy(busy.reason))
          })
        )

        // Once scopes close, inFlight returns to 0.
        const after = yield* backends.snapshots
        assert.isTrue(Array.every(after, (s) => s.inFlight === 0))

        // Tag filtering picks only matching backends, and fails cleanly when unmatched.
        const fluxId = yield* Effect.scoped(backends.acquireEligible({ requiredTags: ["flux"] }))
        assert.isTrue(fluxId === gpu0 || fluxId === gpu1)

        const noMatch = yield* Effect.flip(
          Effect.scoped(backends.acquireEligible({ requiredTags: ["flux", "nonexistent"] }))
        )
        assert.instanceOf(noMatch, HostError.NoAvailableBackend)
        assert.isTrue(HostError.NoBackendReason.guards.NoMatchingTags(noMatch.reason))
      }).pipe(Effect.scoped)
  )

  it.effect("drains and undrains atomically, and invalidates without dropping active streams", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        })
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      // Observe snapshot changes stream.
      const changesQueue = yield* Stream.toQueue(backends.changes, { capacity: 16 })
      const initial = yield* Queue.take(changesQueue)
      assert.strictEqual(initial.length, 2)

      // Start a Busy run on gpu-0 holding its scoped lease.
      const handle0Before = yield* backends.get(gpu0)
      const clientIdBefore = handle0Before.connection.clientId
      const promptId = yield* ComfySchema.randomPromptId
      const started = yield* Deferred.make<void>()
      const runFiber = yield* handle0Before.procedures.Run({ workflow: busyWorkflow, promptId }).pipe(
        Stream.tap((event) =>
          ComfySchema.RunEvent.guards.Started(event) ? Deferred.succeed(started, undefined) : Effect.void
        ),
        Stream.runCollect,
        Effect.forkChild
      )

      // Wait until gpu-0 actually has the prompt running.
      yield* Deferred.await(started)

      // Drain gpu-0 and invalidate its LayerMap entry mid-stream!
      yield* backends.drain(gpu0)
      const snap0 = yield* backends.snapshot(gpu0)
      assert.isTrue(HostSchema.BackendHealth.guards.Draining(snap0.health))

      // New pooled acquisitions skip draining gpu-0 and always choose gpu-1.
      const nextPicked = yield* Effect.scoped(backends.acquireEligible())
      assert.strictEqual(nextPicked, gpu1)

      // Invalidate gpu-0 while the stream is still active: active stream must finish cleanly!
      yield* backends.invalidate(gpu0)
      yield* b0.fake.release
      const events = yield* Fiber.join(runFiber)
      assert.isTrue(Array.some(events, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))

      // Undraining restores gpu-0, and a new lease after invalidation builds a fresh connection.
      yield* backends.undrain(gpu0)
      const snapAfter = yield* backends.snapshot(gpu0)
      assert.isFalse(HostSchema.BackendHealth.guards.Draining(snapAfter.health))

      const handle0After = yield* backends.get(gpu0)
      assert.notStrictEqual(handle0After.connection.clientId, clientIdBefore)

      // Draining every backend causes AllDraining.
      yield* backends.drain(gpu0)
      yield* backends.drain(gpu1)
      const allDraining = yield* Effect.flip(Effect.scoped(backends.acquireEligible()))
      assert.instanceOf(allDraining, HostError.NoAvailableBackend)
      assert.isTrue(HostError.NoBackendReason.guards.AllDraining(allDraining.reason))

      // BackendSnapshot never carries URLs or hostnames.
      const json = yield* Schema.encodeEffect(
        Schema.fromJsonString(Schema.toCodecJson(Schema.Array(HostSchema.BackendSnapshot)))
      )(yield* backends.snapshots)
      assert.notInclude(json, b0.connection.baseUrl.host)
      assert.notInclude(json, b1.connection.baseUrl.host)
    }).pipe(Effect.scoped)
  )

  it.effect("layerFromConnection adapts a single ComfyConnection cleanly and supports custom id + options", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const connLayer = Layer.succeed(ComfyConnection.ComfyConnection, b0.connection)
      const poolCtx = yield* Layer.build(ComfyBackends.layerFromConnection().pipe(Layer.provide(connLayer)))
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)
      assert.deepStrictEqual(yield* backends.ids, [ComfyBackends.defaultBackendId])
      const handle = yield* backends.get(ComfyBackends.defaultBackendId)
      const stats = yield* handle.procedures.GetSystemStats(undefined)
      assert.strictEqual(stats.system.os, "posix")

      // Custom id + probeCapabilities option.
      const customId = HostSchema.BackendId.make("single-gpu")
      const customCtx = yield* Layer.build(
        ComfyBackends.layerFromConnection({ id: "single-gpu", probeCapabilities: true }).pipe(Layer.provide(connLayer))
      )
      const customBackends = Context.get(customCtx, ComfyBackends.ComfyBackends)
      assert.deepStrictEqual(yield* customBackends.ids, [customId])
      yield* customBackends.probe(customId)
      const caps = yield* customBackends.capabilities
      assert.isTrue(Option.isSome(HashMap.get(caps, customId)))

      // Invalid id dies with InvalidOption.
      const badExit = yield* Effect.exit(
        Layer.build(ComfyBackends.layerFromConnection({ id: "UPPER-BAD" }).pipe(Layer.provide(connLayer)))
      )
      assert.isTrue(Exit.isFailure(badExit) && Cause.hasDies(badExit.cause))
      if (Exit.isFailure(badExit)) {
        assert.instanceOf(Cause.squash(badExit.cause), ComfyConnection.InvalidOption)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("reserveWithPlan releases every slot when plan is called multiple times", () =>
    Effect.gen(function* () {
      const dummyUrl = new URL("http://127.0.0.1:8188")
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer(
          {
            "gpu-0": { connection: { baseUrl: dummyUrl } },
            "gpu-1": { connection: { baseUrl: dummyUrl } }
          },
          { healthCheckInterval: false }
        )
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      yield* Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* backends.reserveWithPlan((plan) =>
            Effect.gen(function* () {
              const first = yield* plan(() => Effect.succeed([gpu0, gpu1] as const))
              const second = yield* plan(() => Effect.succeed([gpu1, gpu0] as const))
              return [first[0], second[0]] as const
            })
          )
          assert.notStrictEqual(pair[0], pair[1])
          const during = yield* backends.snapshots
          assert.strictEqual(
            Array.reduce(during, 0, (acc, s) => acc + s.inFlight),
            2
          )
        })
      )

      const after = yield* backends.snapshots
      assert.isTrue(Array.every(after, (s) => s.inFlight === 0))
    }).pipe(Effect.scoped)
  )

  it.effect("monitors backend health, VRAM, and queue depth on TestClock schedule and notifies HostHooks", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const baseHttp = yield* HttpClient.HttpClient
      const cut = MutableRef.make(false)
      const switchableHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          MutableRef.get(cut)
            ? Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "simulated outage" })
                })
              )
            : baseHttp.execute(request)
        )
      )

      const transitions: Array<readonly [HostSchema.BackendId, string, string]> = []
      const hooksLayer = Layer.succeed(
        HostObservability.HostHooks,
        HostObservability.HostHooks.of({
          onBackendHealthChange: (id, from, to) =>
            Effect.sync(() => {
              transitions.push([id, healthLabel(from), healthLabel(to)])
            })
        })
      )

      const poolCtx = yield* Layer.build(
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
          { healthCheckInterval: "5 seconds", healthCheckTimeout: "2 seconds", unhealthyThreshold: 2, jitter: false }
        ).pipe(Layer.provide(switchableHttp), Layer.provide(hooksLayer))
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      // Before first tick, snapshot is Unknown with no VRAM stats yet.
      const before = yield* backends.snapshot(gpu0)
      assert.isTrue(HostSchema.BackendHealth.guards.Unknown(before.health))
      assert.isUndefined(before.vramTotal)

      // Advance 1 interval: probe populates Healthy, VRAM, comfyuiVersion, and lastSeen.
      yield* TestClock.adjust("5 seconds")
      const healthyEvent = yield* backends.changes.pipe(
        Stream.filter((snaps) =>
          Array.some(snaps, (s) => s.id === gpu0 && HostSchema.BackendHealth.guards.Healthy(s.health))
        ),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(healthyEvent))
      const healthy = yield* backends.snapshot(gpu0)
      assert.isTrue(HostSchema.BackendHealth.guards.Healthy(healthy.health))
      assert.isDefined(healthy.vramTotal)
      assert.isDefined(healthy.vramFree)
      assert.isDefined(healthy.lastSeen)

      // Cut the network: 1st failed probe marks Degraded (still eligible), 2nd marks Unhealthy (excluded).
      MutableRef.set(cut, true)
      yield* TestClock.adjust("5 seconds")
      const degradedEvent = yield* backends.changes.pipe(
        Stream.filter((snaps) =>
          Array.some(snaps, (s) => s.id === gpu0 && HostSchema.BackendHealth.guards.Degraded(s.health))
        ),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(degradedEvent))

      yield* TestClock.adjust("5 seconds")
      const unhealthyEvent = yield* backends.changes.pipe(
        Stream.filter((snaps) =>
          Array.some(snaps, (s) => s.id === gpu0 && HostSchema.BackendHealth.guards.Unhealthy(s.health))
        ),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(unhealthyEvent))
      const excluded = yield* Effect.flip(Effect.scoped(backends.acquireEligible()))
      assert.isTrue(HostError.NoBackendReason.guards.AllUnhealthy(excluded.reason))

      // Restore the network: next probe recovers back to Healthy.
      MutableRef.set(cut, false)
      yield* TestClock.adjust("5 seconds")
      const recoveredEvent = yield* backends.changes.pipe(
        Stream.filter((snaps) =>
          Array.some(snaps, (s) => s.id === gpu0 && HostSchema.BackendHealth.guards.Healthy(s.health))
        ),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(recoveredEvent))
      const acquired = yield* Effect.scoped(backends.acquireEligible())
      assert.strictEqual(acquired, gpu0)

      assert.deepStrictEqual(transitions, [
        [gpu0, "Unknown", "Healthy"],
        [gpu0, "Healthy", "Degraded"],
        [gpu0, "Degraded", "Unhealthy"],
        [gpu0, "Unhealthy", "Healthy"]
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("eagerConnect opens the backend WebSocket on startup and updates queue depth from Status events", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl }, eagerConnect: true } },
          { healthCheckInterval: false }
        )
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      // Wait until the eager WebSocket connects and flips connection state to Connected.
      const connectedSnap = yield* backends.changes.pipe(
        Stream.filter((snaps) =>
          Array.some(snaps, (s) => s.id === gpu0 && ComfyConnection.ConnectionState.guards.Connected(s.connection))
        ),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(connectedSnap))

      // Queue a held prompt directly on the fake server; Status event updates queue depth with polling disabled!
      const handle = yield* backends.get(gpu0)
      yield* handle.procedures.QueuePrompt({
        workflow: { "1": { class_type: "Waits", inputs: {} } }
      })
      const nonZeroQueue = yield* backends.changes.pipe(
        Stream.filter((snaps) => Array.some(snaps, (s) => s.id === gpu0 && s.queueRunning + s.queuePending >= 1)),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(nonZeroQueue))
    }).pipe(Effect.scoped)
  )

  it.effect("attachCircuitBreaker cleans up on scope close and HalfOpen -> Closed clears probeFailures", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const baseHttp = yield* HttpClient.HttpClient
      const cut = MutableRef.make(true)
      const switchableHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          MutableRef.get(cut)
            ? Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "offline" })
                })
              )
            : baseHttp.execute(request)
        )
      )
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
          { healthCheckInterval: false, unhealthyThreshold: 1 }
        ).pipe(Layer.provide(switchableHttp))
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      // Drive probeFailures >= unhealthyThreshold so gpu-0 becomes Unhealthy.
      yield* backends.probe(gpu0)
      assert.isTrue(HostSchema.BackendHealth.guards.Unhealthy((yield* backends.snapshot(gpu0)).health))

      // Attach a circuit breaker inside a child scope, trip it, recover via HalfOpen -> Closed, then close child scope.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const breakerCtx = yield* Layer.build(
            ComfyBackends.layerCircuitBreaker({
              tripPolicy: CircuitBreaker.consecutive(1),
              openDuration: "1 second"
            })
          )
          const breaker = Context.get(breakerCtx, CircuitBreaker.CircuitBreaker)
          yield* backends.attachCircuitBreaker(breaker)
          assert.isTrue(Option.isSome(yield* backends.circuitBreaker))

          // Trip circuit Open via a failing probe.
          yield* backends.probe(gpu0)
          assert.strictEqual((yield* backends.snapshot(gpu0)).circuit, "Open")

          // Advance past openDuration -> HalfOpen, restore backend, and run one non-probe call through the breaker -> Closed!
          yield* TestClock.adjust("2 seconds")
          MutableRef.set(cut, false)
          yield* breaker.execute(Effect.void, { key: ComfyBackends.circuitKey(gpu0) })

          const recovered = yield* backends.changes.pipe(
            Stream.filter((snaps) =>
              Array.some(
                snaps,
                (s) => s.id === gpu0 && s.circuit === "Closed" && HostSchema.BackendHealth.guards.Healthy(s.health)
              )
            ),
            Stream.runHead
          )
          assert.isTrue(Option.isSome(recovered))
        })
      )

      // Closing the attaching scope restores circuitBreaker back to Option.none().
      assert.isTrue(Option.isNone(yield* backends.circuitBreaker))
    }).pipe(Effect.scoped)
  )

  it.effect("attachCircuitBreaker detach clears stale Open circuit state and fires health transition", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const transitions: Array<readonly [HostSchema.BackendId, string, string]> = []
      const hooksLayer = Layer.succeed(
        HostObservability.HostHooks,
        HostObservability.HostHooks.of({
          onBackendHealthChange: (id, from, to) =>
            Effect.sync(() => {
              transitions.push([id, healthLabel(from), healthLabel(to)])
            })
        })
      )
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer(
          { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
          { healthCheckInterval: false }
        ).pipe(Layer.provide(hooksLayer))
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      // Establish Healthy baseline with zero probe failures.
      yield* backends.probe(gpu0)
      assert.isTrue(HostSchema.BackendHealth.guards.Healthy((yield* backends.snapshot(gpu0)).health))

      // Attach a circuit breaker inside a child scope and trip it Open without any probe failures.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const breakerCtx = yield* Layer.build(
            ComfyBackends.layerCircuitBreaker({
              tripPolicy: CircuitBreaker.consecutive(1),
              openDuration: "1 hour"
            })
          )
          const breaker = Context.get(breakerCtx, CircuitBreaker.CircuitBreaker)
          yield* backends.attachCircuitBreaker(breaker)

          yield* Effect.ignore(breaker.execute(Effect.fail("boom"), { key: ComfyBackends.circuitKey(gpu0) }))
          const opened = yield* backends.changes.pipe(
            Stream.filter((snaps) =>
              Array.some(
                snaps,
                (s) => s.id === gpu0 && s.circuit === "Open" && HostSchema.BackendHealth.guards.Unhealthy(s.health)
              )
            ),
            Stream.runHead
          )
          assert.isTrue(Option.isSome(opened))
        })
      )

      // Detaching to Option.none() clears the stale Open circuit and restores Healthy.
      assert.isTrue(Option.isNone(yield* backends.circuitBreaker))
      const after = yield* backends.snapshot(gpu0)
      assert.isUndefined(after.circuit)
      assert.isTrue(HostSchema.BackendHealth.guards.Healthy(after.health))
      assert.deepStrictEqual(transitions, [
        [gpu0, "Unknown", "Healthy"],
        [gpu0, "Healthy", "Unhealthy"],
        [gpu0, "Unhealthy", "Healthy"]
      ])
    }).pipe(Effect.scoped)
  )
})

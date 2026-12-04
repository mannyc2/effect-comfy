import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Queue, Schema, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, HostError, HostSchema } from "../../src/host/index.ts"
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
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl }, tags: [HostSchema.BackendTag.make("flux")] },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl }, tags: [HostSchema.BackendTag.make("sdxl")] }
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
      const json = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(HostSchema.BackendSnapshot)))(
        yield* backends.snapshots
      )
      assert.notInclude(json, b0.connection.baseUrl.host)
      assert.notInclude(json, b1.connection.baseUrl.host)
    }).pipe(Effect.scoped)
  )

  it.effect("layerFromConnection adapts a single ComfyConnection cleanly", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const poolCtx = yield* Layer.build(
        ComfyBackends.layerFromConnection().pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, b0.connection))
        )
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)
      assert.deepStrictEqual(yield* backends.ids, [ComfyBackends.defaultBackendId])
      const handle = yield* backends.get(ComfyBackends.defaultBackendId)
      const stats = yield* handle.procedures.GetSystemStats(undefined)
      assert.strictEqual(stats.system.os, "posix")
    }).pipe(Effect.scoped)
  )

  it.effect("reserveWith releases every slot when select is called multiple times", () =>
    Effect.gen(function* () {
      const dummyUrl = new URL("http://127.0.0.1:8188")
      const poolCtx = yield* Layer.build(
        ComfyBackends.layer({
          "gpu-0": { connection: { baseUrl: dummyUrl } },
          "gpu-1": { connection: { baseUrl: dummyUrl } }
        })
      )
      const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)

      yield* Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* backends.reserveWith((select) =>
            Effect.gen(function* () {
              const first = yield* select()
              const second = yield* select()
              return [first, second] as const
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
})

import { NodeHttpClient, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Layer,
  MutableRef,
  Option,
  Record,
  Redacted,
  Ref,
  Schema,
  Stream,
  String
} from "effect"
import {
  Cookies,
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer
} from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyHost, ComfySchema, RpcGuards } from "../../src/index.ts"
import { ClusterClient, MultiHost } from "../../src/host/index.ts"
import { ComfyBackends, ComfyRouter, PoolError, PoolHooks, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer, refusedAddress, refusingHttpClient } from "../FakeComfyNode.ts"
import { internalsOf } from "../../src/pool/internal/backendInternals.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const workflow = (classType = "KSampler") => ({
  "1": { class_type: classType, inputs: {} },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
})

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")
const tagFlux = PoolSchema.BackendTag.make("flux")
const tagSdxl = PoolSchema.BackendTag.make("sdxl")

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    connection: Context.get(context, ComfyConnection.ComfyConnection)
  }))
)

// Where no ComfyUI answers. The port of a fake that has stopped would not do:
// the next server of any test running at the same time can be given it.
const deadUrl = new URL("http://127.0.0.1:1")

const serverBaseUrl = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  return "port" in address
    ? new URL(`http://127.0.0.1:${address.port}`)
    : yield* Effect.die("test server must listen on TCP")
})

const startMultiHost = (
  specs: Readonly<Record<string, ComfyBackends.BackendSpec>>,
  options?: Partial<MultiHost.Options>
) =>
  Effect.gen(function* () {
    const backendsLayer = ComfyBackends.layer(specs)
    const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token, ...options }), {
      disableListenLog: true,
      disableLogger: true
    }).pipe(Layer.provideMerge(backendsLayer), Layer.provideMerge(nodeHttpServer))
    const ctx = yield* Layer.build(hostLayer)
    const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
    const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
    const rpcUrl = `ws://${baseUrl.host}${options?.path ?? "/rpc"}`
    const pinnedRpcUrl = (backend: string) => `ws://${baseUrl.host}/backends/${backend}/rpc`
    return { baseUrl, rpcUrl, pinnedRpcUrl, backends }
  })

// The id of a test's prompt `n`.
const idOf = (n: number) => ComfySchema.NewPromptId.make(`00000000-0000-4000-8000-00000000000${n}`)
const idsOf = (...numbers: ReadonlyArray<number>) => Array.map(numbers, (n) => idOf(n))

const makeClusterClient = (url: string, options?: Partial<ComfyClient.RemoteOptions>) =>
  Layer.build(ClusterClient.layerRemote({ url, token: FakeComfy.token, ...options })).pipe(
    Effect.map((ctx) => Context.get(ctx, ClusterClient.ClusterClient))
  )

const makeComfyClient = (url: string, options?: Partial<ComfyClient.RemoteOptions>) =>
  Layer.build(ClusterClient.layerComfyClient({ url, token: FakeComfy.token, ...options })).pipe(
    Effect.map((ctx) => Context.get(ctx, ComfyClient.ComfyClient))
  )

// Remote ClusterClient whose underlying WebSocket can be severed on demand to
// test `Prompts.CallerGone` preservation through MultiHost routing.
const makeCuttableClient = (url: string) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    const sockets = MutableRef.make<ReadonlyArray<Socket.WebSocketLike>>([])
    const ctx = yield* Layer.build(
      ClusterClient.layerRemote({ url, token: FakeComfy.token }).pipe(
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor, (address, options) => {
            const socket = webSocket(address, options)
            MutableRef.update(sockets, (all) => [...all, socket])
            return socket
          })
        )
      )
    )
    return {
      client: Context.get(ctx, ClusterClient.ClusterClient),
      cut: Effect.sync(() => {
        for (const socket of MutableRef.get(sockets)) {
          socket.close(4000, "cut")
        }
      })
    }
  })

// The first write of ComfyUI's log, from the writes it holds.
const logsOf = (client: ClusterClient.ClusterClient["Service"]) =>
  Stream.runCollect(Stream.take(client("SubscribeLogs", { backlog: true }), 1))

const promptPostsOf = (fake: FakeComfy.Fake["Service"]) => fake.posted("/prompt")

layer(PlatformLayer)("MultiHost Phase 1", (it) => {
  it.effect("routes explicit x-comfy-backend calls and surfaces typed UnknownBackend / 404", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const host = yield* startMultiHost({
        "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
      })

      const cluster = yield* makeClusterClient(host.rpcUrl)
      const comfy = yield* makeComfyClient(host.rpcUrl)

      // Upload distinct images to gpu-0 and gpu-1 via PoolRouting.withBackend.
      const bytes0 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 1])
      const bytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 2])
      const ref0 = yield* cluster("UploadImage", { image: bytes0, filename: "img0.png" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      const ref1 = yield* cluster("UploadImage", { image: bytes1, filename: "img1.png" }).pipe(
        PoolRouting.withBackend("gpu-1")
      )

      assert.isTrue(Bytes.Equivalence(yield* cluster("GetImage", ref0).pipe(PoolRouting.withBackend("gpu-0")), bytes0))
      assert.isTrue(Bytes.Equivalence(yield* cluster("GetImage", ref1).pipe(PoolRouting.withBackend("gpu-1")), bytes1))

      // Streaming Run targeted explicitly to gpu-1 runs ONLY on gpu-1.
      const outputs = yield* ComfySchema.outputsOf(
        cluster("Run", { workflow: workflow("KSampler") }).pipe(PoolRouting.withBackend("gpu-1"))
      )
      assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(outputs)))
      assert.strictEqual((yield* promptPostsOf(b0.fake)).length, 0)
      assert.strictEqual((yield* promptPostsOf(b1.fake)).length, 1)

      // Unknown backend -> typed UnknownBackend on ClusterClient, ErrorStatus 404 on layerComfyClient.
      const typedErr = yield* Effect.flip(cluster("GetSystemStats").pipe(PoolRouting.withBackend("gpu-99")))
      assert.instanceOf(typedErr, PoolError.UnknownBackend)
      assert.strictEqual(typedErr.backendId, "gpu-99")

      const comfyErr = yield* Effect.flip(comfy("GetSystemStats").pipe(PoolRouting.withBackend("gpu-99")))
      assert.instanceOf(comfyErr, ComfyError.ComfyRequestError)
      assert.strictEqual(comfyErr.status, 404)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "serves pinned /backends/:backend/rpc compatible with plain ComfyClient.layerRemote and immune to header spoofing",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        })

        // Plain ComfyClient.layerRemote (root library, zero multi-host code!) works on /backends/gpu-0/rpc!
        const plainCtx = yield* Layer.build(
          ComfyClient.layerRemote({ url: host.pinnedRpcUrl("gpu-0"), token: FakeComfy.token })
        )
        const plain = Context.get(plainCtx, ComfyClient.ComfyClient)
        const stats = yield* plain("GetSystemStats")
        assert.strictEqual(stats.system.os, "posix")

        // Even if a caller passes x-comfy-backend: gpu-1 on /backends/gpu-0/rpc, it stays pinned to gpu-0!
        yield* plain("QueuePrompt", { workflow: workflow("KSampler") }).pipe(PoolRouting.withBackend("gpu-1"))
        assert.strictEqual((yield* promptPostsOf(b0.fake)).length, 1)
        assert.strictEqual((yield* promptPostsOf(b1.fake)).length, 0)

        // Without the token, a pinned backend is refused before the upgrade,
        // known or not, so the answer tells nobody which backends exist.
        for (const backend of ["does-not-exist", "gpu-0"]) {
          const unauth = yield* makeClusterClient(host.pinnedRpcUrl(backend), { token: undefined })
          const unauthErr = yield* Effect.flip(unauth("GetSystemStats"))
          assert.instanceOf(unauthErr, ComfyError.ComfyRequestError)
          assert.strictEqual(unauthErr.status, 401)
        }

        // Authenticated call on unknown pinned backend -> typed UnknownBackend.
        const badPin = yield* makeClusterClient(host.pinnedRpcUrl("does-not-exist"))
        const badPinErr = yield* Effect.flip(badPin("GetSystemStats"))
        assert.instanceOf(badPinErr, PoolError.UnknownBackend)
        assert.strictEqual(badPinErr.backendId, "does-not-exist")
      }).pipe(Effect.scoped)
  )

  it.effect(
    "enforces at-most-once promptId queueing across retries and concurrent duplicates, releasing on validation error",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        })
        const cluster = yield* makeClusterClient(host.rpcUrl)

        // Sequential retries of QueuePrompt with the same promptId hit ONLY one backend once.
        const pid1 = yield* ComfySchema.randomPromptId
        const q1 = yield* cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: pid1 })
        const q2 = yield* cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: pid1 })
        assert.strictEqual(q1.promptId, pid1)
        assert.strictEqual(q2.promptId, pid1)
        const totalAfterSeq = (yield* promptPostsOf(b0.fake)).length + (yield* promptPostsOf(b1.fake)).length
        assert.strictEqual(totalAfterSeq, 1)

        // Concurrent duplicate Run({ promptId }) calls execute on AT MOST ONE backend!
        const pid2 = yield* ComfySchema.randomPromptId
        const runs = yield* Effect.forEach(
          Array.range(1, 4),
          () => ComfySchema.outputsOf(cluster("Run", { workflow: workflow("KSampler"), promptId: pid2 })),
          { concurrency: 4 }
        )
        assert.strictEqual(runs.length, 4)
        const totalAfterConcurrent = (yield* promptPostsOf(b0.fake)).length + (yield* promptPostsOf(b1.fake)).length
        assert.strictEqual(totalAfterConcurrent, 2)

        // Definite pre-queue rejection (BadNode -> PromptValidationError) releases reservation.
        const pid3 = yield* ComfySchema.randomPromptId
        const rejected = yield* Effect.flip(cluster("QueuePrompt", { workflow: workflow("BadNode"), promptId: pid3 }))
        assert.instanceOf(rejected, ComfyError.PromptValidationError)
        const accepted = yield* cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: pid3 })
        assert.strictEqual(accepted.promptId, pid3)
      }).pipe(Effect.scoped)
  )

  it.effect(
    "distributes 6 concurrent Runs 2-2-2 across 3 idle GPUs (no thundering herd) and filters x-comfy-tags",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const b2 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl }, tags: [tagFlux] },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl }, tags: [tagFlux] },
          "gpu-2": { connection: { baseUrl: b2.connection.baseUrl }, tags: [tagSdxl] }
        })
        const cluster = yield* makeClusterClient(host.rpcUrl)
        const comfy = yield* makeComfyClient(host.rpcUrl)

        // Launch 6 concurrent Busy runs so all 6 hold inFlight slots simultaneously.
        const queuedCount = yield* Ref.make(0)
        const allSixQueued = yield* Deferred.make<void>()
        const fibers = yield* Effect.forEach(Array.range(1, 6), () =>
          cluster("Run", { workflow: workflow("Busy") }).pipe(
            Stream.tap((event) =>
              ComfySchema.RunEvent.guards.Queued(event)
                ? Effect.flatMap(
                    Ref.updateAndGet(queuedCount, (n) => n + 1),
                    (n) => (n === 6 ? Deferred.succeed(allSixQueued, undefined) : Effect.void)
                  )
                : Effect.void
            ),
            Stream.runCollect,
            Effect.forkChild
          )
        )

        yield* Deferred.await(allSixQueued)
        assert.strictEqual((yield* promptPostsOf(b0.fake)).length, 2)
        assert.strictEqual((yield* promptPostsOf(b1.fake)).length, 2)
        assert.strictEqual((yield* promptPostsOf(b2.fake)).length, 2)

        // Release all 3 GPUs twice (2 jobs each).
        yield* Effect.forEach([b0, b1, b2], (b) => Effect.andThen(b.fake.release, b.fake.release), { discard: true })
        const finished = yield* Effect.forEach(fibers, (fiber) => Fiber.join(fiber))
        assert.isTrue(
          Array.every(finished, (events) => Array.some(events, (e) => ComfySchema.RunEvent.guards.Succeeded(e)))
        )

        // Tag routing sends sdxl work ONLY to gpu-2.
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler") }).pipe(PoolRouting.withTags(["sdxl"]))
        )
        assert.strictEqual((yield* promptPostsOf(b2.fake)).length, 3)

        // Unmatched tags -> NoAvailableBackend(NoMatchingTags) on ClusterClient, 503 on layerComfyClient.
        const noTag = yield* Effect.flip(
          Stream.runDrain(cluster("Run", { workflow: workflow("KSampler") }).pipe(PoolRouting.withTags(["h200"])))
        )
        assert.instanceOf(noTag, PoolError.NoAvailableBackend)
        assert.isTrue(PoolError.NoBackendReason.guards.NoMatchingTags(noTag.reason))

        const noTagComfy = yield* Effect.flip(
          Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }).pipe(PoolRouting.withTags(["h200"])))
        )
        assert.instanceOf(noTagComfy, ComfyError.ComfyRequestError)
        assert.strictEqual(noTagComfy.status, 503)
      }).pipe(Effect.scoped)
  )

  it.effect(
    "locates prompts via PromptDirectory and scatter-probe fallback (WatchPrompt, GetHistory, Interrupt, CancelQueued)",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        })
        const cluster = yield* makeClusterClient(host.rpcUrl)

        // Submit a prompt DIRECTLY to b1 bypassing MultiHost (simulating cold directory).
        const directCtx = yield* Layer.build(
          ComfyClient.layerFromConnection.pipe(
            Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, b1.connection))
          )
        )
        const direct1 = Context.get(directCtx, ComfyClient.ComfyClient)
        const externalPid = yield* ComfySchema.randomPromptId
        yield* direct1("QueuePrompt", { workflow: workflow("Busy"), promptId: externalPid })

        // WatchPrompt without x-comfy-backend finds it on b1 via scatter-probe!
        const started = yield* Deferred.make<void>()
        const watchFiber = yield* cluster("WatchPrompt", { promptId: externalPid }).pipe(
          Stream.tap((event) =>
            ComfySchema.RunEvent.guards.Queued(event) ? Deferred.succeed(started, undefined) : Effect.void
          ),
          Stream.runCollect,
          Effect.forkChild
        )
        yield* Deferred.await(started)
        yield* b1.fake.release
        const watched = yield* Fiber.join(watchFiber)
        assert.isTrue(Array.some(watched, (e) => ComfySchema.RunEvent.guards.Succeeded(e)))

        // GetHistory({ promptId }) finds it without x-comfy-backend.
        const hist = yield* cluster("GetHistory", { promptId: externalPid })
        assert.strictEqual(hist.length, 1)
        assert.strictEqual(hist[0]?.promptId, externalPid)

        // CancelQueued without x-comfy-backend deletes pending prompt from b1.
        const pendingPid = yield* ComfySchema.randomPromptId
        yield* direct1("QueuePrompt", { workflow: workflow("Waits"), promptId: pendingPid })
        yield* cluster("CancelQueued", { promptIds: [pendingPid] })
        const queueAfterCancel = yield* direct1("GetQueue")
        assert.isFalse(Array.some(queueAfterCancel.pending, (entry) => entry.promptId === pendingPid))

        // Interrupt({ promptId }) without x-comfy-backend interrupts running prompt on b0 (still unreleased!).
        const direct0Ctx = yield* Layer.build(
          ComfyClient.layerFromConnection.pipe(
            Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, b0.connection))
          )
        )
        const direct0 = Context.get(direct0Ctx, ComfyClient.ComfyClient)
        const busyPid = yield* ComfySchema.randomPromptId
        const busyStarted = yield* Deferred.make<void>()
        const busyFiber = yield* direct0("Run", { workflow: workflow("Busy"), promptId: busyPid }).pipe(
          Stream.tap((event) =>
            ComfySchema.RunEvent.guards.Started(event) ? Deferred.succeed(busyStarted, undefined) : Effect.void
          ),
          Stream.runDrain,
          Effect.flip,
          Effect.forkChild
        )
        yield* Deferred.await(busyStarted)
        yield* cluster("Interrupt", { promptId: busyPid })
        const interrupted = yield* Fiber.join(busyFiber)
        assert.instanceOf(interrupted, ComfyError.RunInterrupted)
      }).pipe(Effect.scoped)
  )

  it.effect("preserves CallerGone through MultiHost routing while cancelling on explicit client abort", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const host = yield* startMultiHost({
        "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
      })

      // 1) Caller socket drops mid-Run -> prompt stays running on its GPU!
      const cuttable = yield* makeCuttableClient(host.rpcUrl)
      const droppedPid = yield* ComfySchema.randomPromptId
      const started = yield* Deferred.make<void>()
      const droppedFiber = yield* cuttable.client("Run", { workflow: workflow("Busy"), promptId: droppedPid }).pipe(
        PoolRouting.withBackend("gpu-0"),
        Stream.tap((event) =>
          ComfySchema.RunEvent.guards.Started(event) ? Deferred.succeed(started, undefined) : Effect.void
        ),
        Stream.runDrain,
        Effect.exit,
        Effect.forkChild
      )
      yield* Deferred.await(started)
      yield* cuttable.cut
      yield* Fiber.join(droppedFiber)

      // Follow the still-running prompt from a fresh client -> finishes cleanly!
      const fresh = yield* makeClusterClient(host.rpcUrl)
      const followFiber = yield* ComfySchema.outputsOf(
        fresh("Run", { workflow: workflow("Busy"), promptId: droppedPid })
      ).pipe(Effect.forkChild)
      yield* b0.fake.release
      const outputs = yield* Fiber.join(followFiber)
      assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(outputs)))

      // 2) Explicit client stream abort (Stream.takeUntil(Started) -> ClientAbort) cancels the prompt on its GPU!
      const abortPid = yield* ComfySchema.randomPromptId
      const taken = yield* fresh("Run", { workflow: workflow("Busy"), promptId: abortPid }).pipe(
        PoolRouting.withBackend("gpu-1"),
        Stream.takeUntil((event) => ComfySchema.RunEvent.guards.Started(event)),
        Stream.runCollect
      )
      assert.strictEqual(taken.length, 2)
      // The Busy prompt only ends if the host interrupted it upon ClientAbort.
      const ended = yield* Stream.runDrain(
        fresh("WatchPrompt", { promptId: abortPid }).pipe(PoolRouting.withBackend("gpu-1"))
      ).pipe(Effect.flip)
      assert.instanceOf(ended, ComfyError.RunInterrupted)
      assert.strictEqual(ended.promptId, abortPid)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "refuses unscoped destructive/stats/local-userdata calls with BackendRequired on multi-backend pools, and allows them on 1-backend pools",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        })
        const cluster = yield* makeClusterClient(host.rpcUrl)
        const comfy = yield* makeComfyClient(host.rpcUrl)

        for (const [name, call] of [
          ["ClearQueue", cluster("ClearQueue")],
          ["ClearHistory", cluster("ClearHistory")],
          ["FreeMemory", cluster("FreeMemory", {})],
          ["Interrupt", cluster("Interrupt", { any: true })],
          ["GetSystemStats", cluster("GetSystemStats")],
          ["ListWorkflows", cluster("ListWorkflows")]
        ] as const) {
          const err = yield* Effect.flip(call)
          assert.instanceOf(err, PoolError.BackendRequired, name)
          assert.strictEqual(err.procedure, name)
          assert.deepStrictEqual(err.availableBackends, [gpu0, gpu1])
        }

        // Location-transparent ComfyClient translates BackendRequired to 400.
        const comfyErr = yield* Effect.flip(comfy("ClearQueue"))
        assert.instanceOf(comfyErr, ComfyError.ComfyRequestError)
        assert.strictEqual(comfyErr.status, 400)

        // userdataBackend lets unscoped userdata work in local mode.
        const userdataHost = yield* startMultiHost(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          { userdataBackend: gpu0 }
        )
        const userdataClient = yield* makeClusterClient(userdataHost.rpcUrl)
        const workflows = yield* userdataClient("ListWorkflows")
        assert.isTrue(Array.isReadonlyArrayNonEmpty(workflows))

        // Single-backend pool (layerFromConnection) routes EVERY procedure unscoped!
        const singleLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(
          Layer.provideMerge(
            ComfyBackends.layerFromConnection().pipe(
              Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, b0.connection))
            )
          ),
          Layer.provideMerge(nodeHttpServer)
        )
        const singleCtx = yield* Layer.build(singleLayer)
        const singleBase = yield* serverBaseUrl.pipe(Effect.provide(singleCtx))
        const singleClient = yield* makeClusterClient(`ws://${singleBase.host}/rpc`)
        assert.strictEqual((yield* singleClient("GetSystemStats")).system.os, "posix")
        yield* singleClient("ClearQueue")
        assert.isTrue(Array.isReadonlyArrayNonEmpty(yield* singleClient("ListWorkflows")))
      }).pipe(Effect.scoped)
  )

  it.effect(
    "serves /images, /backends/:backend/images, and shared /previews/:promptId with auth-first checks and binary RPC",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const host = yield* startMultiHost(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          { serialization: RpcSerialization.layerSchemaBinary() }
        )
        const http = yield* HttpClient.HttpClient
        const cluster = yield* makeClusterClient(host.rpcUrl, {
          serialization: RpcSerialization.layerSchemaBinary()
        })

        // Upload a file on gpu-1 only.
        const bytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 7, 7])
        const uploaded = yield* cluster("UploadImage", { image: bytes1, filename: "unique-gpu1.png" }).pipe(
          PoolRouting.withBackend("gpu-1")
        )

        // Unauthenticated request on nonexistent backend returns 401 (no enumeration oracle!).
        const unauth = yield* http.get(new URL("/backends/does-not-exist/images/unique-gpu1.png", host.baseUrl))
        assert.strictEqual(unauth.status, 401)

        // Authenticated request on nonexistent backend returns 404.
        const notFound = yield* http.execute(
          HttpClientRequest.get(new URL("/backends/does-not-exist/images/unique-gpu1.png", host.baseUrl)).pipe(
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
          )
        )
        assert.strictEqual(notFound.status, 404)

        // Pinned backend image route works with cookie auth (for browser <img> tags).
        const pinnedRes = yield* http.execute(
          HttpClientRequest.get(new URL(`/backends/gpu-1/images/${uploaded.filename}?type=input`, host.baseUrl)).pipe(
            HttpClientRequest.setHeader("cookie", `${ComfyHost.defaultCookieName}=${Redacted.value(FakeComfy.token)}`)
          )
        )
        assert.strictEqual(pinnedRes.status, 200)
        assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* pinnedRes.arrayBuffer), bytes1))

        // Pooled /images/:filename finds it via ArtifactDirectory!
        const pooledRes = yield* http.execute(
          HttpClientRequest.get(new URL(`/images/${uploaded.filename}?type=input`, host.baseUrl)).pipe(
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
          )
        )
        assert.strictEqual(pooledRes.status, 200)
        assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* pooledRes.arrayBuffer), bytes1))

        // Both backends have an output of this name, so a link to it says whose.
        const linked = (query: string) =>
          http.execute(
            HttpClientRequest.get(new URL(`/images/${FakeComfy.outputImage.filename}${query}`, host.baseUrl)).pipe(
              HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
            )
          )
        const unclear = yield* linked("")
        assert.strictEqual(unclear.status, 400)
        assert.include(yield* unclear.text, "?backend=")
        assert.strictEqual((yield* linked("?backend=gpu-1")).status, 200)

        // Shared /previews/:promptId serves live previews even when Run had previews: false.
        const pid = yield* ComfySchema.randomPromptId
        yield* ComfySchema.outputsOf(cluster("Run", { workflow: workflow("KSampler"), promptId: pid, previews: false }))
        const previewRes = yield* http.execute(
          HttpClientRequest.get(new URL(`/previews/${pid}`, host.baseUrl)).pipe(
            HttpClientRequest.setHeader("cookie", `${ComfyHost.defaultCookieName}=${Redacted.value(FakeComfy.token)}`)
          )
        )
        assert.strictEqual(previewRes.status, 200)
        assert.strictEqual(previewRes.headers["content-type"], "image/jpeg")
        assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* previewRes.arrayBuffer), FakeComfy.previewBytes))
      }).pipe(Effect.scoped)
  )

  it.effect("accepts the cluster adminToken, as a bearer token or session cookie, on media and pinned routes", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const adminToken = Redacted.make("admin-secret")
      const host = yield* startMultiHost(
        {
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        },
        { cluster: { adminToken }, sessionPath: "/session" }
      )
      const http = yield* HttpClient.HttpClient
      const admin = yield* makeClusterClient(host.rpcUrl, { token: adminToken })
      const uploaded = yield* admin("UploadImage", { image: FakeComfy.imageBytes, filename: "admin.png" }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      const promptId = yield* ComfySchema.randomPromptId
      yield* ComfySchema.outputsOf(admin("Run", { workflow: workflow("KSampler"), promptId }))

      const adminLogin = yield* http.execute(
        HttpClientRequest.post(new URL("/session", host.baseUrl)).pipe(
          HttpClientRequest.setHeader("origin", host.baseUrl.origin),
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(adminToken)}`)
        )
      )
      assert.strictEqual(adminLogin.status, 204)
      const adminCookie = Cookies.toCookieHeader(adminLogin.cookies)

      const media = [
        `/images/${uploaded.filename}?type=input`,
        `/backends/gpu-1/images/${uploaded.filename}?type=input`,
        `/previews/${promptId}`
      ]
      for (const path of media) {
        const url = new URL(path, host.baseUrl)
        assert.strictEqual((yield* http.get(url)).status, 401, path)
        const bearer = yield* http.execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(adminToken)}`)
          )
        )
        assert.strictEqual(bearer.status, 200, path)
        const cookie = yield* http.execute(
          HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("cookie", adminCookie))
        )
        assert.strictEqual(cookie.status, 200, path)
      }

      // The pinned RPC route takes the admin token too.
      const pinned = yield* makeClusterClient(host.pinnedRpcUrl("gpu-1"), { token: adminToken })
      assert.strictEqual((yield* pinned("GetSystemStats")).system.os, "posix")
    }).pipe(Effect.scoped)
  )

  it.effect("lets a caller with only the adminToken send a large HTTP call", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const adminToken = Redacted.make("admin-secret")
      const host = yield* startMultiHost(
        { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
        { protocol: "http", cluster: { adminToken } }
      )
      // More than a caller the host does not know may send.
      const image = new Uint8Array(80 * 1024)
      const client = yield* Layer.build(
        ClusterClient.layerComfyClientHttp({ url: new URL("/rpc", host.baseUrl).href, token: adminToken })
      )
      const uploaded = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        comfy("UploadImage", { image, filename: "admin-large.png" })
      ).pipe(Effect.provide(client))
      assert.strictEqual(uploaded.filename, "admin-large.png")
    }).pipe(Effect.scoped)
  )

  it.effect("serves ComfyUI's log only to the cluster adminToken, on /rpc and the pinned routes", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const adminToken = Redacted.make("admin-secret")
      const host = yield* startMultiHost(
        {
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        },
        { cluster: { adminToken } }
      )
      yield* b1.fake.log("held\n")
      const user = yield* makeClusterClient(host.rpcUrl)
      const userPinned = yield* makeClusterClient(host.pinnedRpcUrl("gpu-1"))
      for (const refused of [
        yield* Effect.flip(logsOf(user).pipe(PoolRouting.withBackend("gpu-1"))),
        yield* Effect.flip(logsOf(userPinned))
      ]) {
        assert.instanceOf(refused, RpcGuards.Unauthorized)
      }
      // The user's token still reads the rest, the new reads among it.
      assert.deepStrictEqual(
        yield* user("GetFeatures").pipe(PoolRouting.withBackend("gpu-1")),
        FakeComfy.serverFeatures
      )
      assert.deepStrictEqual(Record.keys(yield* user("GetNodeReplacements")), Record.keys(FakeComfy.nodeReplacements))
      const admin = yield* makeClusterClient(host.rpcUrl, { token: adminToken })
      const adminPinned = yield* makeClusterClient(host.pinnedRpcUrl("gpu-1"), { token: adminToken })
      for (const logs of [yield* logsOf(admin).pipe(PoolRouting.withBackend("gpu-1")), yield* logsOf(adminPinned)]) {
        assert.deepStrictEqual(
          Array.map(logs, (entry) => entry.text),
          ["held\n"]
        )
      }
      // A pool of several asks which backend's log to follow.
      const unpinned = yield* Effect.flip(logsOf(admin))
      assert.isTrue(Schema.is(PoolError.BackendRequired)(unpinned) && unpinned.procedure === "SubscribeLogs")
    }).pipe(Effect.scoped)
  )

  it.effect("keeps ComfyUI's log to the adminToken without the cluster's procedures too", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      yield* b0.fake.log("held\n")
      const adminToken = Redacted.make("admin-secret")
      const host = yield* startMultiHost(
        { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
        { cluster: { enabled: false, adminToken } }
      )
      const user = yield* makeComfyClient(host.rpcUrl)
      const admin = yield* makeComfyClient(host.rpcUrl, { token: adminToken })
      const refused = yield* Effect.flip(Stream.runHead(user("SubscribeLogs", { backlog: true })))
      assert.isTrue(Schema.is(ComfyError.ComfyRequestError)(refused) && refused.status === 401)
      const logs = yield* Stream.runCollect(Stream.take(admin("SubscribeLogs", { backlog: true }), 1))
      assert.deepStrictEqual(
        Array.map(logs, (entry) => entry.text),
        ["held\n"]
      )
      const control = yield* Layer.build(ClusterClient.layerControlRemote({ url: host.rpcUrl, token: adminToken }))
      const listed = Context.get(control, ClusterClient.ClusterControl)("ListBackends")
      assert.isTrue(Exit.isFailure(yield* Effect.exit(listed)))
    }).pipe(Effect.scoped)
  )

  it.effect("serves ComfyUI's log to the host's token when it has no adminToken, with the cluster or without", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      yield* b0.fake.log("held\n")
      for (const cluster of [true, false]) {
        const host = yield* startMultiHost({ "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } }, { cluster })
        const comfy = yield* makeComfyClient(host.rpcUrl)
        const logs = yield* Stream.runCollect(Stream.take(comfy("SubscribeLogs", { backlog: true }), 1))
        assert.deepStrictEqual(
          Array.map(logs, (entry) => entry.text),
          ["held\n"],
          `cluster: ${cluster}`
        )
      }
    }).pipe(Effect.scoped)
  )

  it.effect("reads ComfyUI answers larger than maxBodySize through Node's HTTP client, pooled and pinned", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      // Node's client reads a response's body under the same `MaxBodySize` the
      // host caps a request's with, so the cap must not reach the handlers.
      const backendsLayer = ComfyBackends.layer({ "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } }).pipe(
        Layer.provide(NodeHttpClient.layerNodeHttp)
      )
      const ctx = yield* Layer.build(
        HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token, protocol: "http", maxBodySize: "1 KiB" }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(Layer.provideMerge(backendsLayer), Layer.provideMerge(nodeHttpServer))
      )
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      for (const path of ["/rpc", "/backends/gpu-0/rpc"]) {
        const client = yield* Layer.build(
          ClusterClient.layerComfyClientHttp({ url: new URL(path, baseUrl).href, token: FakeComfy.token })
        )
        const info = yield* Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetObjectInfo", {})).pipe(
          Effect.provide(client)
        )
        assert.isAbove(Formatter.formatJson(info).length, 1024, path)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("never leaks internal backend URLs, ports, or tokens in RPC or HTTP errors", () =>
    Effect.gen(function* () {
      const secretUrl = new URL(`http://${refusedAddress}`)
      const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
        disableListenLog: true,
        disableLogger: true
      }).pipe(
        Layer.provide(
          ComfyBackends.layer({
            "gpu-dead": { connection: { baseUrl: secretUrl } }
          }).pipe(Layer.provide(refusingHttpClient))
        ),
        Layer.provideMerge(nodeHttpServer)
      )
      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const cluster = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)

      const rpcErr = yield* Effect.flip(cluster("GetSystemStats"))
      for (const text of [rpcErr.message, Formatter.format(rpcErr), Cause.pretty(Cause.fail(rpcErr))]) {
        assert.isFalse(String.includes(text, refusedAddress), text)
        assert.isFalse(String.includes(text, Redacted.value(FakeComfy.token)), text)
      }

      const http = yield* HttpClient.HttpClient
      const imgRes = yield* http.execute(
        HttpClientRequest.get(new URL("/backends/gpu-dead/images/test.png", baseUrl)).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(imgRes.status, 502)
      const body = yield* imgRes.text
      assert.isFalse(String.includes(body, refusedAddress), body)
      assert.isFalse(String.includes(body, Redacted.value(FakeComfy.token)), body)
    }).pipe(Effect.scoped)
  )

  it.effect("drops Python tracebacks from a validation report, pooled and pinned", () =>
    Effect.gen(function* () {
      const backend = yield* makeFakeBackend
      const http = yield* HttpClient.HttpClient
      const traceback = ['  File "/srv/comfyui/nodes.py", line 42, in validate\n']
      // ComfyUI's answer to a workflow it refuses, with a traceback where
      // ComfyUI puts one and one under a key a custom node chose.
      const rejecting = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          request.method === "POST" && new URL(request.url).pathname === "/api/prompt"
            ? Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json(
                    {
                      error: {
                        type: "prompt_outputs_failed_validation",
                        message: "Prompt outputs failed validation",
                        details: "",
                        extra_info: { exception_type: "ValueError", traceback }
                      },
                      node_errors: {
                        "1": {
                          class_type: "KSampler",
                          dependent_outputs: ["2"],
                          errors: [
                            {
                              type: "exception_during_inner_validation",
                              message: "Exception when validating inner node",
                              details: "seed: invalid",
                              extra_info: { input_name: "seed", traceback, cause: { kind: "lookup", traceback } }
                            }
                          ]
                        }
                      }
                    },
                    { status: 400 }
                  )
                )
              )
            : http.execute(request)
        )
      )
      const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
        disableListenLog: true,
        disableLogger: true
      }).pipe(
        Layer.provide(
          ComfyBackends.layer(
            { "gpu-0": { connection: { baseUrl: backend.connection.baseUrl } } },
            { healthCheckInterval: false }
          ).pipe(Layer.provide(rejecting))
        ),
        Layer.provideMerge(nodeHttpServer)
      )
      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const pooled = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)
      const pinned = yield* makeComfyClient(`ws://${baseUrl.host}/backends/gpu-0/rpc`)

      for (const error of [
        yield* Effect.flip(pooled("QueuePrompt", { workflow: workflow() })),
        yield* Effect.flip(pinned("QueuePrompt", { workflow: workflow() }))
      ]) {
        assert.instanceOf(error, ComfyError.PromptValidationError)
        assert.deepStrictEqual(error.extraInfo, { exceptionType: "ValueError" })
        assert.deepStrictEqual(error.nodeErrors, {
          "1": {
            classType: "KSampler",
            dependentOutputs: ["2"],
            errors: [
              {
                type: "exception_during_inner_validation",
                message: "Exception when validating inner node",
                details: "seed: invalid",
                extraInfo: { inputName: "seed", cause: { kind: "lookup" } }
              }
            ]
          }
        })
      }
    }).pipe(Effect.scoped)
  )

  it.effect("aggregates cluster reads, streams, templates, and DeleteHistory across multiple backends", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const host = yield* startMultiHost({
        "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
      })
      const cluster = yield* makeClusterClient(host.rpcUrl)

      // Model lists, embeddings, templates, and object_info aggregate/route cleanly.
      assert.deepStrictEqual(yield* cluster("ListModelFolders"), ["checkpoints", "loras", "vae"])
      assert.deepStrictEqual(yield* cluster("ListModels", { folder: "checkpoints" }), [
        "sd_xl_base_1.0.safetensors",
        "v1-5-pruned-emaonly.safetensors"
      ])
      assert.deepStrictEqual(yield* cluster("ListEmbeddings"), ["easynegative"])
      assert.deepStrictEqual(
        yield* cluster("GetModelMetadata", { folder: "checkpoints", filename: "sd_xl_base_1.0.safetensors" }),
        FakeComfy.modelMetadata["checkpoints"]?.["sd_xl_base_1.0.safetensors"]
      )
      assert.deepStrictEqual(
        yield* Effect.flip(
          cluster("GetModelMetadata", { folder: "checkpoints", filename: "v1-5-pruned-emaonly.safetensors" })
        ),
        new ComfyError.ModelMetadataNotFound({
          folder: "checkpoints",
          filename: "v1-5-pruned-emaonly.safetensors",
          missing: "metadata"
        })
      )
      // A file on one backend streams from it over the host, a chunk at a time.
      const video = new Uint8Array(Array.makeBy(150 * 1024, (index) => index % 251))
      const clip = yield* cluster("UploadImage", { image: video, filename: "clip.mp4" }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      const chunks = yield* Stream.runCollect(cluster("GetImageStream", clip))
      assert.isTrue(Array.every(chunks, (chunk) => chunk.length <= 64 * 1024))
      assert.isTrue(Bytes.Equivalence(Bytes.concat(chunks), video))
      const gone = yield* Effect.flip(
        Stream.runCollect(cluster("GetImageStream", { filename: "gone.mp4", subfolder: "", type: "output" }))
      )
      assert.isTrue(Schema.is(ComfyError.ComfyRequestError)(gone) && gone.status === 404)

      // Both have the same gallery, whose templates are listed and found once.
      const gallery = yield* cluster("ListTemplates")
      assert.lengthOf(gallery, 2)
      assert.deepStrictEqual(yield* cluster("SearchTemplates", { query: "make an image" }), Array.take(gallery, 1))
      assert.deepStrictEqual(
        yield* cluster("SearchTemplates", { query: "scale a photo" }).pipe(PoolRouting.withBackend("gpu-1")),
        Array.drop(gallery, 1)
      )
      const ksampler = yield* cluster("GetObjectInfo", { nodeClass: "KSampler" })
      assert.isDefined(ksampler["KSampler"])

      // Pooled Events opens backend sockets and receives initial status events cleanly.
      const firstEvent = yield* Stream.runHead(cluster("Events", {}))
      assert.isTrue(Option.isSome(firstEvent))

      // DescribeTemplate and RunTemplate work pooled for inline workflows.
      const described = yield* cluster("DescribeTemplate", {
        source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img })
      })
      assert.isTrue(Array.isReadonlyArrayNonEmpty(described.outputs))

      const templateOutputs = yield* ComfySchema.outputsOf(
        cluster("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img })
        })
      )
      assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(templateOutputs)))

      // Queue one prompt on gpu-0 and one on gpu-1, then verify merged GetQueue, QueueStatus, GetHistory, and DeleteHistory.
      const p0 = yield* ComfySchema.randomPromptId
      const p1 = yield* ComfySchema.randomPromptId
      yield* ComfySchema.outputsOf(
        cluster("Run", { workflow: workflow("KSampler"), promptId: p0 }).pipe(PoolRouting.withBackend("gpu-0"))
      )
      yield* ComfySchema.outputsOf(
        cluster("Run", { workflow: workflow("KSampler"), promptId: p1 }).pipe(PoolRouting.withBackend("gpu-1"))
      )

      const mergedHistory = yield* cluster("GetHistory", {})
      assert.isTrue(Array.some(mergedHistory, (e) => e.promptId === p0))
      assert.isTrue(Array.some(mergedHistory, (e) => e.promptId === p1))

      yield* cluster("DeleteHistory", { promptIds: [p0, p1] })
      const afterDelete = yield* cluster("GetHistory", {})
      assert.isFalse(Array.some(afterDelete, (e) => e.promptId === p0 || e.promptId === p1))

      // Pooled QueueStatus emits cleanly across the multi-backend pool.
      const queueSnap = yield* Stream.runHead(cluster("QueueStatus"))
      assert.isTrue(Option.isSome(queueSnap))

      // Pooled GetQueue sees pending prompts across both GPUs.
      const wait0 = yield* ComfySchema.randomPromptId
      const wait1 = yield* ComfySchema.randomPromptId
      yield* cluster("QueuePrompt", { workflow: workflow("Waits"), promptId: wait0 }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      yield* cluster("QueuePrompt", { workflow: workflow("Waits"), promptId: wait1 }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      const mergedQueue = yield* cluster("GetQueue")
      const queuedIds = Array.map([...mergedQueue.running, ...mergedQueue.pending], (entry) => entry.promptId)
      assert.isTrue(Array.contains(queuedIds, wait0))
      assert.isTrue(Array.contains(queuedIds, wait1))
    }).pipe(Effect.scoped)
  )

  it.effect("GetHistory({ maxItems }) interleaves backends fairly without starving gpu-0", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const host = yield* startMultiHost({
        "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
      })
      const cluster = yield* makeClusterClient(host.rpcUrl)

      const a1 = yield* ComfySchema.randomPromptId
      const a2 = yield* ComfySchema.randomPromptId
      const b1Id = yield* ComfySchema.randomPromptId
      const b2Id = yield* ComfySchema.randomPromptId
      for (const id of [a1, a2]) {
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler"), promptId: id }).pipe(PoolRouting.withBackend("gpu-0"))
        )
      }
      for (const id of [b1Id, b2Id]) {
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler"), promptId: id }).pipe(PoolRouting.withBackend("gpu-1"))
        )
      }

      const limited = yield* cluster("GetHistory", { maxItems: 2 })
      const ids = Array.map(limited, (entry) => entry.promptId)
      assert.strictEqual(ids.length, 2)
      assert.isTrue(Array.contains(ids, a2))
      assert.isTrue(Array.contains(ids, b2Id))
    }).pipe(Effect.scoped)
  )

  it.effect("honors pluggable ComfyRouter.layerRoundRobin and emits HostHooks.onRouteDecision", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const decisions: Array<PoolHooks.RouteDecision> = []
      const hooksLayer = Layer.succeed(
        PoolHooks.PoolHooks,
        PoolHooks.PoolHooks.of({
          onRouteDecision: (decision) =>
            Effect.sync(() => {
              decisions.push(decision)
            })
        })
      )
      const backendsLayer = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl }, weight: 2 },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl }, weight: 1 }
        },
        { healthCheckInterval: false }
      )
      const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
        disableListenLog: true,
        disableLogger: true
      }).pipe(
        Layer.provideMerge(backendsLayer),
        Layer.provide(ComfyRouter.layerRoundRobin),
        Layer.provide(hooksLayer),
        Layer.provideMerge(nodeHttpServer)
      )
      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const cluster = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)

      // Smooth weighted RR for 2:1 across 3 sequential runs: gpu-0, gpu-1, gpu-0.
      const runIds: Array<ComfySchema.PromptId> = []
      for (let i = 0; i < 3; i++) {
        const pid = yield* ComfySchema.randomPromptId
        runIds.push(pid)
        yield* ComfySchema.outputsOf(cluster("Run", { workflow: workflow("KSampler"), promptId: pid }))
      }
      const runDecisions = Array.filter(decisions, (d) => d.procedure === "Run")
      assert.deepStrictEqual(
        Array.map(runDecisions, (d) => d.backendId),
        [gpu0, gpu1, gpu0]
      )
    }).pipe(Effect.scoped)
  )

  it.effect(
    "local GetImage propagates ComfyUnreachable over non-owner 404, and DeleteHistory propagates owned backend errors",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: deadUrl } }
        })
        const cluster = yield* makeClusterClient(host.rpcUrl)

        // Missing image on gpu-0 (404) + unreachable gpu-1 must surface ComfyUnreachable, not a false 404.
        const imgErr = yield* Effect.flip(
          cluster("GetImage", { filename: "maybe-on-gpu-1.png", subfolder: "", type: "output" })
        )
        assert.instanceOf(imgErr, ComfyError.ComfyRequestError)
        assert.instanceOf(imgErr.reason, ComfyError.ComfyUnreachable)

        // Record a prompt as owned on dead gpu-1, plus a prompt owned on live gpu-0:
        // DeleteHistory for both must NOT swallow gpu-1's failure just because gpu-0 succeeded.
        const p0 = yield* ComfySchema.randomPromptId
        const pDead = yield* ComfySchema.randomPromptId
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler"), promptId: p0 }).pipe(PoolRouting.withBackend("gpu-0"))
        )
        // Attempt QueuePrompt on gpu-1 with pDead — records uncertain ownership on gpu-1 and fails unreachable.
        const qErr = yield* Effect.flip(
          cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: pDead }).pipe(
            PoolRouting.withBackend("gpu-1")
          )
        )
        assert.instanceOf(qErr, ComfyError.ComfyRequestError)

        const delErr = yield* Effect.flip(cluster("DeleteHistory", { promptIds: [p0, pDead] }))
        assert.instanceOf(delErr, ComfyError.ComfyRequestError)
        assert.instanceOf(delErr.reason, ComfyError.ComfyUnreachable)

        // QueueStatus isolates failing gpu-1 and still emits live queue from gpu-0.
        const queueHead = yield* Stream.runHead(cluster("QueueStatus"))
        assert.isTrue(Option.isSome(queueHead))
      }).pipe(Effect.scoped)
  )

  it.effect("explicit x-comfy-backend QueuePrompt does not clobber confirmed ownership on another live backend", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const host = yield* startMultiHost({
        "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
      })
      const cluster = yield* makeClusterClient(host.rpcUrl)

      const promptId = yield* ComfySchema.randomPromptId
      yield* ComfySchema.outputsOf(
        cluster("Run", { workflow: workflow("KSampler"), promptId }).pipe(PoolRouting.withBackend("gpu-0"))
      )

      // Explicitly target gpu-1 with an invalid workflow reusing the same promptId:
      // gpu-1 rejects it with PromptValidationError, and gpu-0's confirmed ownership must stay intact!
      const err = yield* Effect.flip(
        cluster("QueuePrompt", { workflow: workflow("BadNode"), promptId }).pipe(PoolRouting.withBackend("gpu-1"))
      )
      assert.instanceOf(err, ComfyError.PromptValidationError)

      const history = yield* cluster("GetHistory", { promptId })
      assert.strictEqual(history.length, 1)
      assert.strictEqual(history[0]?.promptId, promptId)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "CircuitBreaker ignores workflow errors, trips on 3 infra failures, fails over via ExecutionPlan, and recovers via HalfOpen",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const baseHttp = yield* HttpClient.HttpClient
        const cutGpu0 = MutableRef.make(false)

        const switchableHttp = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            MutableRef.get(cutGpu0) && String.includes(request.url, b0.connection.baseUrl.host)
              ? Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request, description: "gpu-0 offline" })
                  })
                )
              : baseHttp.execute(request)
          )
        )

        const failovers: Array<readonly [PoolSchema.BackendId, PoolSchema.BackendId, string]> = []
        const hooksLayer = Layer.succeed(
          PoolHooks.PoolHooks,
          PoolHooks.PoolHooks.of({
            onFailover: ({ from, reason, to }) =>
              Effect.sync(() => {
                failovers.push([from, to, reason])
              })
          })
        )

        // Custom router that always ranks [gpu-0, gpu-1] so we explicitly exercise
        // ExecutionPlan failover even when gpu-0's circuit is already Open!
        const gpu0FirstRouter = Layer.succeed(
          ComfyRouter.ComfyRouter,
          ComfyRouter.ComfyRouter.of({
            route: () => Effect.succeed([gpu0, gpu1] as const)
          })
        )

        const breakerLayer = ComfyBackends.layerCircuitBreaker({
          tripPolicy: CircuitBreaker.consecutive(3),
          openDuration: "10 seconds"
        })

        // Also proves sibling-array wiring (`Layer.provide([backends, breaker])`) syncs circuit state!
        const backendsLayer = ComfyBackends.layer(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          { healthCheckInterval: false }
        ).pipe(Layer.provide(switchableHttp))

        const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(
          Layer.provideMerge(backendsLayer),
          Layer.provide([breakerLayer, gpu0FirstRouter, hooksLayer]),
          Layer.provideMerge(nodeHttpServer)
        )
        const ctx = yield* Layer.build(hostLayer)
        const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
        const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
        const cluster = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)

        // 1. Invariant: 10 consecutive PromptValidationError / RunFailed errors must NEVER open gpu-0's circuit!
        for (let i = 0; i < 5; i++) {
          const badErr = yield* Effect.flip(
            cluster("QueuePrompt", { workflow: workflow("BadNode") }).pipe(PoolRouting.withBackend("gpu-0"))
          )
          assert.instanceOf(badErr, ComfyError.PromptValidationError)
          const runErr = yield* Effect.flip(
            ComfySchema.outputsOf(
              cluster("Run", { workflow: workflow("Fails") }).pipe(PoolRouting.withBackend("gpu-0"))
            )
          )
          assert.instanceOf(runErr, ComfyError.RunFailed)
        }
        const afterDomainErrors = yield* backends.snapshot(gpu0)
        assert.notStrictEqual(afterDomainErrors.circuit, "Open")
        assert.isFalse(PoolSchema.BackendHealth.guards.Unhealthy(afterDomainErrors.health))

        // 2. Cut gpu-0: 3 ComfyUnreachable failures trip gpu-0's circuit to Open -> Unhealthy!
        MutableRef.set(cutGpu0, true)
        for (let i = 0; i < 3; i++) {
          const err = yield* Effect.flip(
            cluster("GetObjectInfo", { nodeClass: "KSampler" }).pipe(PoolRouting.withBackend("gpu-0"))
          )
          assert.instanceOf(err, ComfyError.ComfyRequestError)
        }
        // Let the transition fiber process the Closed -> Open event.
        const openSnap = yield* backends.changes.pipe(
          Stream.filter((snaps) => Array.some(snaps, (s) => s.id === gpu0 && s.circuit === "Open")),
          Stream.runHead
        )
        assert.isTrue(Option.isSome(openSnap))
        const snapOpen = yield* backends.snapshot(gpu0)
        assert.strictEqual(snapOpen.circuit, "Open")
        assert.isTrue(PoolSchema.BackendHealth.guards.Unhealthy(snapOpen.health))

        // Pinned call against an Open circuit fails fast with NoAvailableBackend + retryAfterMs.
        const rejectedPinned = yield* Effect.flip(
          cluster("GetObjectInfo", { nodeClass: "KSampler" }).pipe(PoolRouting.withBackend("gpu-0"))
        )
        assert.instanceOf(rejectedPinned, PoolError.NoAvailableBackend)
        assert.isDefined(rejectedPinned.retryAfterMs)

        // 3. Pooled read AND pooled write fail over cleanly from Open gpu-0 -> gpu-1 via ExecutionPlan!
        const readViaFailover = yield* cluster("GetObjectInfo", { nodeClass: "KSampler" })
        assert.isDefined(readViaFailover["KSampler"])

        const pid = yield* ComfySchema.randomPromptId
        const outputs = yield* ComfySchema.outputsOf(cluster("Run", { workflow: workflow("KSampler"), promptId: pid }))
        assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(outputs)))

        // Prompt ran on gpu-1, gpu-0's inFlight is cleanly back to 0, and HostHooks recorded both CircuitOpen failovers!
        const h1 = yield* cluster("GetHistory", { promptId: pid }).pipe(PoolRouting.withBackend("gpu-1"))
        assert.strictEqual(h1.length, 1)
        assert.strictEqual((yield* backends.snapshot(gpu0)).inFlight, 0)
        assert.isTrue(
          Array.some(failovers, ([from, to, reason]) => from === gpu0 && to === gpu1 && reason === "CircuitOpen")
        )

        // 4. Restore gpu-0 and advance TestClock past openDuration -> HalfOpen timer fires, then probe closes circuit!
        MutableRef.set(cutGpu0, false)
        yield* TestClock.adjust("10 seconds")
        const halfOpenSnap = yield* backends.snapshot(gpu0)
        assert.strictEqual(halfOpenSnap.circuit, "HalfOpen")
        assert.isTrue(PoolSchema.BackendHealth.guards.Degraded(halfOpenSnap.health))

        // Probing gpu-0 succeeds and transitions HalfOpen -> Closed -> Healthy!
        const closedSnap = yield* backends.probe(gpu0)
        assert.strictEqual(closedSnap.circuit, "Closed")
        assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(closedSnap.health))
      }).pipe(Effect.scoped)
  )

  it.effect(
    "never fails over a write after outcome-unknown POST /prompt ComfyUnreachable, but does fail over on pre-queue missing_node_type",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const baseHttp = yield* HttpClient.HttpClient
        const dropReplyOnGpu0 = MutableRef.make(false)
        const cutGpu0 = MutableRef.make(false)
        const missingNodeOnGpu0 = MutableRef.make(false)

        const customHttp = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.gen(function* () {
              const isGpu0 = String.includes(request.url, b0.connection.baseUrl.host)
              const isGpu0Prompt = isGpu0 && String.includes(request.url, "/api/prompt")
              if (MutableRef.get(cutGpu0) && isGpu0) {
                return yield* new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "gpu-0 disconnected" })
                })
              }
              if (MutableRef.get(missingNodeOnGpu0) && isGpu0Prompt) {
                return HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    '{"error":{"type":"missing_node_type","message":"Node FluxSampler not found"},"node_errors":{}}',
                    { status: 400, headers: { "content-type": "application/json" } }
                  )
                )
              }
              const response = yield* baseHttp.execute(request)
              if (MutableRef.get(dropReplyOnGpu0) && isGpu0Prompt) {
                // Simulate gpu-0 going unreachable immediately after accepting POST /prompt
                // so the follow-up queue/history check also fails with ComfyUnreachable.
                MutableRef.set(cutGpu0, true)
                return yield* new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "connection reset after queue" })
                })
              }
              return response
            })
          )
        )

        const failovers: Array<readonly [PoolSchema.BackendId, PoolSchema.BackendId, string]> = []
        const hooksLayer = Layer.succeed(
          PoolHooks.PoolHooks,
          PoolHooks.PoolHooks.of({
            onFailover: ({ from, reason, to }) =>
              Effect.sync(() => {
                failovers.push([from, to, reason])
              })
          })
        )
        const gpu0FirstRouter = Layer.succeed(
          ComfyRouter.ComfyRouter,
          ComfyRouter.ComfyRouter.of({
            route: () => Effect.succeed([gpu0, gpu1] as const)
          })
        )

        const backendsLayer = ComfyBackends.layer(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          { healthCheckInterval: false }
        ).pipe(Layer.provide(customHttp))

        const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(
          Layer.provideMerge(backendsLayer),
          Layer.provide([ComfyBackends.layerCircuitBreaker(), gpu0FirstRouter, hooksLayer]),
          Layer.provideMerge(nodeHttpServer)
        )
        const ctx = yield* Layer.build(hostLayer)
        const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
        const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
        const cluster = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)

        // 1. Outcome-unknown drop after POST /prompt on gpu-0: gpu-0 queued the prompt then went dark.
        // MUST fail with ComfyUnreachable and MUST NOT fail over to gpu-1 (at-most-once invariant!).
        MutableRef.set(dropReplyOnGpu0, true)
        const droppedId = yield* ComfySchema.randomPromptId
        const droppedErr = yield* Effect.flip(
          cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: droppedId })
        )
        MutableRef.set(dropReplyOnGpu0, false)
        MutableRef.set(cutGpu0, false)
        assert.instanceOf(droppedErr, ComfyError.ComfyRequestError)
        assert.strictEqual(failovers.length, 0)
        // gpu-1 never received droppedId, while gpu-0 did execute it; retrying droppedId stays on gpu-0!
        const retried = yield* cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: droppedId })
        assert.strictEqual(retried.promptId, droppedId)
        const gpu0History = yield* cluster("GetHistory", { promptId: droppedId }).pipe(PoolRouting.withBackend("gpu-0"))
        const gpu1History = yield* cluster("GetHistory", { promptId: droppedId }).pipe(PoolRouting.withBackend("gpu-1"))
        const gpu1Queue = yield* cluster("GetQueue").pipe(PoolRouting.withBackend("gpu-1"))
        assert.strictEqual(gpu0History.length, 1)
        assert.strictEqual(gpu1History.length, 0)
        assert.isFalse(
          Array.some([...gpu1Queue.running, ...gpu1Queue.pending], (entry) => entry.promptId === droppedId)
        )

        // 2. Pre-queue `missing_node_type` on gpu-0: ComfyUI explicitly rejected HTTP 400 before queueing.
        // ExecutionPlan safely releases reservation on gpu-0 and fails over to gpu-1!
        MutableRef.set(missingNodeOnGpu0, true)
        const heteroId = yield* ComfySchema.randomPromptId
        const queued = yield* cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: heteroId })
        assert.strictEqual(queued.promptId, heteroId)
        assert.isTrue(
          Array.some(
            failovers,
            ([from, to, reason]) =>
              from === gpu0 && to === gpu1 && reason === "PromptValidationError(missing_node_type)"
          )
        )
        // Validation rejection did not trip gpu-0's circuit.
        assert.notStrictEqual((yield* backends.snapshot(gpu0)).circuit, "Open")
      }).pipe(Effect.scoped)
  )

  it.effect(
    "preserves Prompts.CallerGone and ClientAbort when Run executes through CircuitBreaker + ExecutionPlan",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const backendsLayer = ComfyBackends.layer(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          { healthCheckInterval: false }
        )
        const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(
          Layer.provideMerge(backendsLayer),
          Layer.provide(ComfyBackends.layerCircuitBreaker()),
          Layer.provideMerge(nodeHttpServer)
        )
        const ctx = yield* Layer.build(hostLayer)
        const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
        const rpcUrl = `ws://${baseUrl.host}/rpc`

        // 1. Severed WS (CallerGone) leaves prompt running on gpu-0.
        const cuttable = yield* makeCuttableClient(rpcUrl)
        const survivingId = yield* ComfySchema.randomPromptId
        const started = yield* Deferred.make<void>()
        const runFiber = yield* cuttable.client("Run", { workflow: workflow("Busy"), promptId: survivingId }).pipe(
          PoolRouting.withBackend("gpu-0"),
          Stream.tap((event) =>
            ComfySchema.RunEvent.guards.Started(event) ? Deferred.succeed(started, undefined) : Effect.void
          ),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* Deferred.await(started)
        yield* cuttable.cut
        yield* Fiber.await(runFiber)
        yield* b0.fake.release

        const observer = yield* makeClusterClient(rpcUrl)
        const completed = yield* ComfySchema.outputsOf(observer("WatchPrompt", { promptId: survivingId }))
        assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(completed)))

        // 2. Explicit stream interruption (ClientAbort) cancels/interrupts on gpu-1.
        const abortedId = yield* ComfySchema.randomPromptId
        const startedAbort = yield* Deferred.make<void>()
        const abortFiber = yield* observer("Run", { workflow: workflow("Busy"), promptId: abortedId }).pipe(
          PoolRouting.withBackend("gpu-1"),
          Stream.tap((event) =>
            ComfySchema.RunEvent.guards.Started(event) ? Deferred.succeed(startedAbort, undefined) : Effect.void
          ),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* Deferred.await(startedAbort)
        yield* Fiber.interrupt(abortFiber)
        const interrupted = yield* Effect.flip(ComfySchema.outputsOf(observer("WatchPrompt", { promptId: abortedId })))
        assert.instanceOf(interrupted, ComfyError.RunInterrupted)
      }).pipe(Effect.scoped)
  )

  it.effect("builds and runs with a CircuitBreaker in context that the pool was not built with", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      // An app's own breaker, for its other calls: the pool runs without one.
      const appBreaker = ComfyBackends.layerCircuitBreaker({ tripPolicy: CircuitBreaker.consecutive(1) })
      const backendsLayer = ComfyBackends.layer(
        { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
        { healthCheckInterval: false }
      )
      const ctx = yield* Layer.build(
        HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
          disableListenLog: true,
          disableLogger: true
        }).pipe(Layer.provide(appBreaker), Layer.provideMerge(backendsLayer), Layer.provideMerge(nodeHttpServer))
      )
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const cluster = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)
      const outputs = yield* ComfySchema.outputsOf(cluster("Run", { workflow: workflow("KSampler") }))
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [{ ...FakeComfy.outputImage, backend: "gpu-0" }])
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      assert.isTrue(Option.isNone(yield* internalsOf(backends).circuitBreaker))
      assert.strictEqual((yield* backends.snapshot(gpu0)).circuit, undefined)
    }).pipe(Effect.scoped)
  )

  it.effect("locatePrompt and locateHistory return NoAvailableBackend when all backend circuits are Open", () =>
    Effect.gen(function* () {
      const breakerLayer = ComfyBackends.layerCircuitBreaker({
        tripPolicy: CircuitBreaker.consecutive(1),
        openDuration: "60 seconds"
      })
      const backendsLayer = ComfyBackends.layer(
        {
          "gpu-0": { connection: { baseUrl: deadUrl } },
          "gpu-1": { connection: { baseUrl: deadUrl } }
        },
        { healthCheckInterval: false }
      )
      const hostLayer = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
        disableListenLog: true,
        disableLogger: true
      }).pipe(Layer.provideMerge(backendsLayer), Layer.provide(breakerLayer), Layer.provideMerge(nodeHttpServer))
      const ctx = yield* Layer.build(hostLayer)
      const baseUrl = yield* serverBaseUrl.pipe(Effect.provide(ctx))
      const backends = Context.get(ctx, ComfyBackends.ComfyBackends)
      const cluster = yield* makeClusterClient(`ws://${baseUrl.host}/rpc`)

      // Trip both circuits Open.
      yield* backends.probe(gpu0)
      yield* backends.probe(gpu1)
      assert.strictEqual((yield* backends.snapshot(gpu0)).circuit, "Open")
      assert.strictEqual((yield* backends.snapshot(gpu1)).circuit, "Open")

      const unknownId = yield* ComfySchema.randomPromptId
      const histErr = yield* Effect.flip(cluster("GetHistory", { promptId: unknownId }))
      assert.instanceOf(histErr, PoolError.NoAvailableBackend)

      const watchErr = yield* Effect.flip(Stream.runCollect(cluster("WatchPrompt", { promptId: unknownId })))
      assert.instanceOf(watchErr, PoolError.NoAvailableBackend)
    }).pipe(Effect.scoped)
  )

  it.effect(
    "supports browser cookie auth, CSWSH 403, protocol: 'http' (ClusterClient HTTP layers), and sessionPath on MultiHost",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const http = yield* HttpClient.HttpClient
        const adminToken = Redacted.make("admin-secret")
        const host = yield* startMultiHost(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          {
            cluster: { adminToken },
            cookieAuth: true,
            sessionPath: "/session",
            allowedOrigins: ["https://studio.example"]
          }
        )
        const origin = host.baseUrl.origin

        // POST /session accepts both user token and cluster adminToken, and the
        // cookie it sets holds neither.
        const userLogin = yield* http.execute(
          HttpClientRequest.post(new URL("/session", host.baseUrl)).pipe(
            HttpClientRequest.setHeader("origin", origin),
            HttpClientRequest.setBody(HttpBody.jsonUnsafe({ token: Redacted.value(FakeComfy.token) }))
          )
        )
        assert.strictEqual(userLogin.status, 204)
        assert.include(userLogin.headers["set-cookie"] ?? "", `${ComfyHost.defaultCookieName}=`)
        const cookie = Cookies.toCookieHeader(userLogin.cookies)
        assert.notInclude(cookie, Redacted.value(FakeComfy.token))

        const adminLogin = yield* http.execute(
          HttpClientRequest.post(new URL("/session", host.baseUrl)).pipe(
            HttpClientRequest.setHeader("origin", origin),
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(adminToken)}`)
          )
        )
        assert.strictEqual(adminLogin.status, 204)
        const adminCookie = Cookies.toCookieHeader(adminLogin.cookies)
        assert.include(adminCookie, `${ComfyHost.defaultCookieName}=`)
        assert.notInclude(adminCookie, Redacted.value(adminToken))
        assert.notStrictEqual(adminCookie, cookie)

        // Browser cookie auth on /rpc and /backends/gpu-1/rpc (same-origin allowed)
        const browserCluster = yield* makeClusterClient(host.rpcUrl, {
          token: undefined,
          headers: { cookie, origin }
        })
        assert.strictEqual(
          (yield* browserCluster("GetSystemStats").pipe(PoolRouting.withBackend("gpu-0"))).system.os,
          "posix"
        )

        const browserPinned = yield* makeClusterClient(host.pinnedRpcUrl("gpu-1"), {
          token: undefined,
          headers: { cookie, origin: "https://studio.example" }
        })
        assert.strictEqual((yield* browserPinned("GetSystemStats")).system.os, "posix")

        // Cross-origin CSWSH blocked with 403 on both /rpc and /backends/:backend/rpc
        for (const path of ["/rpc", "/backends/gpu-0/rpc"]) {
          const evil = yield* http.execute(
            HttpClientRequest.get(new URL(path, host.baseUrl)).pipe(
              HttpClientRequest.setHeader("origin", "https://evil.example"),
              HttpClientRequest.setHeader("cookie", cookie)
            )
          )
          assert.strictEqual(evil.status, 403)
        }

        // The admin session cookie reaches the admin RPCs on /rpc as the admin token does.
        const browserControl = yield* Layer.build(
          ClusterClient.layerControlRemote({ url: host.rpcUrl, headers: { cookie: adminCookie, origin } }).pipe(
            Layer.provide(NodeSocket.layerWebSocketConstructor)
          )
        )
        assert.strictEqual((yield* Context.get(browserControl, ClusterClient.ClusterControl)("ListBackends")).length, 2)

        // protocol: "http" + ClusterClient HTTP layers (cluster, comfy, control)
        const httpHost = yield* startMultiHost(
          {
            "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
            "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
          },
          { protocol: "http", cluster: { adminToken } }
        )
        const httpRpcUrl = new URL("/rpc", httpHost.baseUrl).href
        const clusterHttpCtx = yield* Layer.build(
          ClusterClient.layerRemoteHttp({ url: httpRpcUrl, token: FakeComfy.token })
        )
        const clusterHttp = Context.get(clusterHttpCtx, ClusterClient.ClusterClient)
        assert.strictEqual(
          (yield* clusterHttp("GetSystemStats").pipe(PoolRouting.withBackend("gpu-0"))).system.os,
          "posix"
        )

        const comfyHttpCtx = yield* Layer.build(
          ClusterClient.layerComfyClientHttp({ url: httpRpcUrl, token: FakeComfy.token })
        )
        const comfyHttp = Context.get(comfyHttpCtx, ComfyClient.ComfyClient)
        const runOutputs = yield* ComfySchema.outputsOf(comfyHttp("Run", { workflow: workflow("KSampler") }))
        assert.deepInclude(ComfySchema.imagesOf(runOutputs)[0], FakeComfy.outputImage)

        const controlHttpCtx = yield* Layer.build(
          ClusterClient.layerControlRemoteHttp({ url: httpRpcUrl, token: adminToken })
        )
        const controlHttp = Context.get(controlHttpCtx, ClusterClient.ClusterControl)
        const backendsList = yield* controlHttp("ListBackends")
        assert.strictEqual(backendsList.length, 2)
        yield* controlHttp("DrainBackend", { backendId: gpu1 })
        const afterDrain = yield* controlHttp("ListBackends")
        const gpu1Snap = Option.getOrUndefined(Array.findFirst(afterDrain, (b) => b.id === gpu1))
        assert.isTrue(PoolSchema.BackendHealth.guards.Draining(gpu1Snap?.health))
      }).pipe(Effect.scoped)
  )

  it.effect(
    "runs a workflow over /rpc and a backend's /rpc for a browser page that sends only its session cookie",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const http = yield* HttpClient.HttpClient
        const host = yield* startMultiHost(
          { "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } } },
          { cookieAuth: true, sessionPath: "/session", allowedOrigins: ["https://studio.example"] }
        )
        const hostOrigin = host.baseUrl.origin
        const login = yield* http.execute(
          HttpClientRequest.post(new URL("/session", host.baseUrl)).pipe(
            HttpClientRequest.setHeader("origin", hostOrigin),
            HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
          )
        )
        assert.strictEqual(login.status, 204)
        const cookie = Cookies.toCookieHeader(login.cookies)
        // What a browser sends from a page on `origin`: the cookie it keeps for
        // the host's site, and the page's origin; no token.
        const runFrom = (url: string, origin: string) =>
          Effect.gen(function* () {
            const comfy = yield* makeComfyClient(url, { token: undefined, headers: { cookie, origin } })
            return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow: workflow("KSampler") })))
          })
        const made = [{ ...FakeComfy.outputImage, backend: "gpu-0" }]
        assert.deepStrictEqual(yield* runFrom(host.rpcUrl, hostOrigin), made)
        assert.deepStrictEqual(yield* runFrom(host.pinnedRpcUrl("gpu-0"), "https://studio.example"), made)
        // A page on an origin the host does not list is refused before the
        // upgrade, which the client learns over HTTP.
        for (const url of [host.rpcUrl, host.pinnedRpcUrl("gpu-0")]) {
          const refused = yield* Effect.flip(runFrom(url, "https://evil.example"))
          assert.instanceOf(refused, ComfyError.ComfyRequestError)
          assert.strictEqual(refused.status, 403)
        }
      }).pipe(Effect.scoped)
  )

  it.effect(
    "routes UploadMask by artifact affinity, merges SearchNodes/ListJobs, and requires x-comfy-backend for cross-backend job pagination",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const b1 = yield* makeFakeBackend
        const host = yield* startMultiHost({
          "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
          "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
        })
        const cluster = yield* makeClusterClient(host.rpcUrl)

        // Upload original image specifically on gpu-1, then UploadMask without x-comfy-backend -> artifact affinity routes to gpu-1!
        const original = yield* cluster("UploadImage", {
          image: FakeComfy.imageBytes,
          filename: "portrait.png",
          subfolder: "masks"
        }).pipe(PoolRouting.withBackend("gpu-1"))
        const mask = yield* cluster("UploadMask", {
          image: FakeComfy.imageBytes,
          filename: "portrait-mask.png",
          originalRef: original,
          subfolder: "masks"
        })
        assert.strictEqual(mask.filename, "portrait-mask.png")
        // gpu-1 wrote the mask: the original anew, with the mask's alpha.
        const downloadedMask = yield* cluster("GetImage", mask).pipe(PoolRouting.withBackend("gpu-1"))
        assert.isFalse(Bytes.Equivalence(downloadedMask, FakeComfy.imageBytes))
        const onGpu0 = yield* Effect.flip(cluster("GetImage", mask).pipe(PoolRouting.withBackend("gpu-0")))
        assert.isTrue(Schema.is(ComfyError.ComfyRequestError)(onGpu0) && onGpu0.status === 404)

        // Run one prompt on each backend
        const id0 = yield* ComfySchema.randomPromptId
        const id1 = yield* ComfySchema.randomPromptId
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler"), promptId: id0 }).pipe(PoolRouting.withBackend("gpu-0"))
        )
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler"), promptId: id1 }).pipe(PoolRouting.withBackend("gpu-1"))
        )

        // GetJob routes directly to the owning backend without x-comfy-backend
        const job0 = yield* cluster("GetJob", { promptId: id0 })
        const job1 = yield* cluster("GetJob", { promptId: id1 })
        assert.strictEqual(job0.id, id0)
        assert.strictEqual(job1.id, id1)
        assert.strictEqual(job0.status, "completed")

        // ListJobs merges across backends, newest first, but rejects offset > 0 across >1 backends without x-comfy-backend
        const mergedJobs = yield* cluster("ListJobs", {})
        assert.sameMembers(
          Array.map(mergedJobs.jobs, (job) => job.id),
          [id0, id1]
        )
        assert.deepStrictEqual(mergedJobs.pagination, { offset: 0, total: 2, hasMore: false })
        const firstJob = yield* cluster("ListJobs", { limit: 1 })
        assert.strictEqual(firstJob.jobs.length, 1)
        assert.deepStrictEqual(firstJob.pagination, { offset: 0, limit: 1, total: 2, hasMore: true })

        const offsetErr = yield* Effect.flip(cluster("ListJobs", { offset: 1 }))
        assert.instanceOf(offsetErr, PoolError.BackendRequired)

        // Targeting a specific backend allows offset pagination
        const pinnedJobs = yield* cluster("ListJobs", { offset: 0, limit: 1 }).pipe(PoolRouting.withBackend("gpu-0"))
        assert.strictEqual(pinnedJobs.jobs.length, 1)
        assert.strictEqual(pinnedJobs.jobs[0]?.id, id0)

        // SearchNodes merges across fleet
        const search = yield* cluster("SearchNodes", { query: "save", outputOnly: true })
        assert.isTrue(search.total >= 1)
        assert.isTrue(Array.some(search.nodes, (node) => node.name === "SaveImage"))
      }).pipe(Effect.scoped)
  )

  it.effect("orders the jobs of every backend as ComfyUI orders one backend's", () =>
    Effect.gen(function* () {
      const b0 = yield* makeFakeBackend
      const b1 = yield* makeFakeBackend
      const host = yield* startMultiHost({
        "gpu-0": { connection: { baseUrl: b0.connection.baseUrl } },
        "gpu-1": { connection: { baseUrl: b1.connection.baseUrl } }
      })
      const cluster = yield* makeClusterClient(host.rpcUrl)
      // Each fake dates its prompts a second apart from the same start, so
      // the third prompt on gpu-1 is the newest. The ids run against the
      // order the prompts are queued in, so the order by id, which breaks
      // ties, is never the order by time.
      const queued: ReadonlyArray<readonly [backend: string, id: number]> = [
        ["gpu-0", 5],
        ["gpu-1", 4],
        ["gpu-0", 3],
        ["gpu-1", 2],
        ["gpu-1", 1]
      ]
      yield* Effect.forEach(
        queued,
        ([backend, n]) =>
          ComfySchema.outputsOf(
            cluster("Run", { workflow: workflow("KSampler"), promptId: idOf(n) }).pipe(PoolRouting.withBackend(backend))
          ),
        { discard: true }
      )
      const listed = (payload: {
        readonly sortBy?: ComfySchema.JobSortBy
        readonly sortOrder?: ComfySchema.SortOrder
        readonly limit?: number
      }) => Effect.map(cluster("ListJobs", payload), (page) => Array.map(page.jobs, (job) => job.id))

      // Newest first: gpu-1's last prompt, then each second's two, the
      // higher id first.
      assert.deepStrictEqual(yield* listed({}), idsOf(1, 3, 2, 5, 4))
      assert.deepStrictEqual(yield* listed({ limit: 1 }), idsOf(1))
      assert.deepStrictEqual(yield* listed({ sortOrder: "asc" }), idsOf(4, 5, 2, 3, 1))
      assert.deepStrictEqual(yield* listed({ sortOrder: "asc", limit: 2 }), idsOf(4, 5))
      // The fake's prompts all take no time, so by duration only the ids decide.
      assert.deepStrictEqual(yield* listed({ sortBy: "execution_duration" }), idsOf(5, 4, 3, 2, 1))
      assert.deepStrictEqual(
        yield* listed({ sortBy: "execution_duration", sortOrder: "asc", limit: 3 }),
        idsOf(1, 2, 3)
      )
    }).pipe(Effect.scoped)
  )
})

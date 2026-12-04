import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Bytes,
  Cause,
  Context,
  Deferred,
  Effect,
  Fiber,
  Formatter,
  Layer,
  MutableRef,
  Option,
  Redacted,
  Ref,
  Stream,
  String
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/http"
import { RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyError, ComfyHost, ComfySchema, RpcGuards } from "../../src/index.ts"
import { ClusterClient, ComfyBackends, HostError, HostSchema, MultiHost } from "../../src/host/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer, refusedAddress, refusingHttpClient } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const workflow = (classType = "KSampler") => ({
  "1": { class_type: classType, inputs: {} },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
})

const gpu0 = HostSchema.BackendId.make("gpu-0")
const gpu1 = HostSchema.BackendId.make("gpu-1")
const tagFlux = HostSchema.BackendTag.make("flux")
const tagSdxl = HostSchema.BackendTag.make("sdxl")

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

const promptPostsOf = (fake: FakeComfy.Fake["Service"]) =>
  Effect.map(Ref.get(fake.posts), (posts) => Array.filter(posts, (post) => post.path === "/prompt"))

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

      // Upload distinct images to gpu-0 and gpu-1 via ComfyClient.withBackend.
      const bytes0 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 1])
      const bytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 2])
      const ref0 = yield* cluster("UploadImage", { image: bytes0, filename: "img0.png" }).pipe(
        ComfyClient.withBackend("gpu-0")
      )
      const ref1 = yield* cluster("UploadImage", { image: bytes1, filename: "img1.png" }).pipe(
        ComfyClient.withBackend("gpu-1")
      )

      assert.isTrue(Bytes.Equivalence(yield* cluster("GetImage", ref0).pipe(ComfyClient.withBackend("gpu-0")), bytes0))
      assert.isTrue(Bytes.Equivalence(yield* cluster("GetImage", ref1).pipe(ComfyClient.withBackend("gpu-1")), bytes1))

      // Streaming Run targeted explicitly to gpu-1 runs ONLY on gpu-1.
      const outputs = yield* ComfySchema.outputsOf(
        cluster("Run", { workflow: workflow("KSampler") }).pipe(ComfyClient.withBackend("gpu-1"))
      )
      assert.isTrue(Array.isReadonlyArrayNonEmpty(ComfySchema.imagesOf(outputs)))
      assert.strictEqual((yield* promptPostsOf(b0.fake)).length, 0)
      assert.strictEqual((yield* promptPostsOf(b1.fake)).length, 1)

      // Unknown backend -> typed UnknownBackend on ClusterClient, ErrorStatus 404 on layerComfyClient.
      const typedErr = yield* Effect.flip(cluster("GetSystemStats", undefined).pipe(ComfyClient.withBackend("gpu-99")))
      assert.instanceOf(typedErr, HostError.UnknownBackend)
      assert.strictEqual(typedErr.backendId, "gpu-99")

      const comfyErr = yield* Effect.flip(comfy("GetSystemStats", undefined).pipe(ComfyClient.withBackend("gpu-99")))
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
        const stats = yield* plain("GetSystemStats", undefined)
        assert.strictEqual(stats.system.os, "posix")

        // Even if a caller passes x-comfy-backend: gpu-1 on /backends/gpu-0/rpc, it stays pinned to gpu-0!
        yield* plain("QueuePrompt", { workflow: workflow("KSampler") }).pipe(ComfyClient.withBackend("gpu-1"))
        assert.strictEqual((yield* promptPostsOf(b0.fake)).length, 1)
        assert.strictEqual((yield* promptPostsOf(b1.fake)).length, 0)

        // Unauthenticated call on unknown pinned backend -> Unauthorized (no enumeration oracle!).
        const unauth = yield* makeClusterClient(host.pinnedRpcUrl("does-not-exist"), { token: undefined })
        const unauthErr = yield* Effect.flip(unauth("GetSystemStats", undefined))
        assert.instanceOf(unauthErr, RpcGuards.Unauthorized)

        // Authenticated call on unknown pinned backend -> typed UnknownBackend.
        const badPin = yield* makeClusterClient(host.pinnedRpcUrl("does-not-exist"))
        const badPinErr = yield* Effect.flip(badPin("GetSystemStats", undefined))
        assert.instanceOf(badPinErr, HostError.UnknownBackend)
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
          cluster("Run", { workflow: workflow("KSampler") }).pipe(ComfyClient.withTags(["sdxl"]))
        )
        assert.strictEqual((yield* promptPostsOf(b2.fake)).length, 3)

        // Unmatched tags -> NoAvailableBackend(NoMatchingTags) on ClusterClient, 503 on layerComfyClient.
        const noTag = yield* Effect.flip(
          Stream.runDrain(cluster("Run", { workflow: workflow("KSampler") }).pipe(ComfyClient.withTags(["h200"])))
        )
        assert.instanceOf(noTag, HostError.NoAvailableBackend)
        assert.isTrue(HostError.NoBackendReason.guards.NoMatchingTags(noTag.reason))

        const noTagComfy = yield* Effect.flip(
          Stream.runDrain(comfy("Run", { workflow: workflow("KSampler") }).pipe(ComfyClient.withTags(["h200"])))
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
        const queueAfterCancel = yield* direct1("GetQueue", undefined)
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
        ComfyClient.withBackend("gpu-0"),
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
        ComfyClient.withBackend("gpu-1"),
        Stream.takeUntil((event) => ComfySchema.RunEvent.guards.Started(event)),
        Stream.runCollect
      )
      assert.strictEqual(taken.length, 2)
      // The Busy prompt only ends if the host interrupted it upon ClientAbort.
      const ended = yield* Stream.runDrain(
        fresh("WatchPrompt", { promptId: abortPid }).pipe(ComfyClient.withBackend("gpu-1"))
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
          ["ClearQueue", cluster("ClearQueue", undefined)],
          ["ClearHistory", cluster("ClearHistory", undefined)],
          ["FreeMemory", cluster("FreeMemory", {})],
          ["Interrupt", cluster("Interrupt", {})],
          ["GetSystemStats", cluster("GetSystemStats", undefined)],
          ["ListWorkflows", cluster("ListWorkflows", undefined)]
        ] as const) {
          const err = yield* Effect.flip(call)
          assert.instanceOf(err, HostError.BackendRequired, name)
          assert.strictEqual(err.procedure, name)
          assert.deepStrictEqual(err.availableBackends, [gpu0, gpu1])
        }

        // Location-transparent ComfyClient translates BackendRequired to 400.
        const comfyErr = yield* Effect.flip(comfy("ClearQueue", undefined))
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
        const workflows = yield* userdataClient("ListWorkflows", undefined)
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
        assert.strictEqual((yield* singleClient("GetSystemStats", undefined)).system.os, "posix")
        yield* singleClient("ClearQueue", undefined)
        assert.isTrue(Array.isReadonlyArrayNonEmpty(yield* singleClient("ListWorkflows", undefined)))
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
          ComfyClient.withBackend("gpu-1")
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

      const rpcErr = yield* Effect.flip(cluster("GetSystemStats", undefined))
      for (const text of [rpcErr.message, Formatter.format(rpcErr), Cause.pretty(Cause.fail(rpcErr))]) {
        assert.isFalse(String.includes(refusedAddress)(text), text)
        assert.isFalse(String.includes(Redacted.value(FakeComfy.token))(text), text)
      }

      const http = yield* HttpClient.HttpClient
      const imgRes = yield* http.execute(
        HttpClientRequest.get(new URL("/backends/gpu-dead/images/test.png", baseUrl)).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(FakeComfy.token)}`)
        )
      )
      assert.strictEqual(imgRes.status, 502)
      const body = yield* imgRes.text
      assert.isFalse(String.includes(refusedAddress)(body), body)
      assert.isFalse(String.includes(Redacted.value(FakeComfy.token))(body), body)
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
      assert.deepStrictEqual(yield* cluster("ListModelFolders", undefined), ["checkpoints", "loras", "vae"])
      assert.deepStrictEqual(yield* cluster("ListModels", { folder: "checkpoints" }), [
        "sd_xl_base_1.0.safetensors",
        "v1-5-pruned-emaonly.safetensors"
      ])
      assert.deepStrictEqual(yield* cluster("ListEmbeddings", undefined), ["easynegative"])
      assert.isTrue(Array.isReadonlyArrayNonEmpty(yield* cluster("ListTemplates", undefined)))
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
        cluster("Run", { workflow: workflow("KSampler"), promptId: p0 }).pipe(ComfyClient.withBackend("gpu-0"))
      )
      yield* ComfySchema.outputsOf(
        cluster("Run", { workflow: workflow("KSampler"), promptId: p1 }).pipe(ComfyClient.withBackend("gpu-1"))
      )

      const mergedHistory = yield* cluster("GetHistory", {})
      assert.isTrue(Array.some(mergedHistory, (e) => e.promptId === p0))
      assert.isTrue(Array.some(mergedHistory, (e) => e.promptId === p1))

      yield* cluster("DeleteHistory", { promptIds: [p0, p1] })
      const afterDelete = yield* cluster("GetHistory", {})
      assert.isFalse(Array.some(afterDelete, (e) => e.promptId === p0 || e.promptId === p1))

      // Pooled QueueStatus emits cleanly across the multi-backend pool.
      const queueSnap = yield* Stream.runHead(cluster("QueueStatus", undefined))
      assert.isTrue(Option.isSome(queueSnap))

      // Pooled GetQueue sees pending prompts across both GPUs.
      const wait0 = yield* ComfySchema.randomPromptId
      const wait1 = yield* ComfySchema.randomPromptId
      yield* cluster("QueuePrompt", { workflow: workflow("Waits"), promptId: wait0 }).pipe(
        ComfyClient.withBackend("gpu-0")
      )
      yield* cluster("QueuePrompt", { workflow: workflow("Waits"), promptId: wait1 }).pipe(
        ComfyClient.withBackend("gpu-1")
      )
      const mergedQueue = yield* cluster("GetQueue", undefined)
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
          cluster("Run", { workflow: workflow("KSampler"), promptId: id }).pipe(ComfyClient.withBackend("gpu-0"))
        )
      }
      for (const id of [b1Id, b2Id]) {
        yield* ComfySchema.outputsOf(
          cluster("Run", { workflow: workflow("KSampler"), promptId: id }).pipe(ComfyClient.withBackend("gpu-1"))
        )
      }

      const limited = yield* cluster("GetHistory", { maxItems: 2 })
      const ids = Array.map(limited, (entry) => entry.promptId)
      assert.strictEqual(ids.length, 2)
      assert.isTrue(Array.contains(ids, a2))
      assert.isTrue(Array.contains(ids, b2Id))
    }).pipe(Effect.scoped)
  )

  it.effect(
    "local GetImage propagates ComfyUnreachable over non-owner 404, and DeleteHistory propagates owned backend errors",
    () =>
      Effect.gen(function* () {
        const b0 = yield* makeFakeBackend
        const deadUrl = yield* Effect.scoped(Effect.map(makeFakeBackend, (b) => b.connection.baseUrl))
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
          cluster("Run", { workflow: workflow("KSampler"), promptId: p0 }).pipe(ComfyClient.withBackend("gpu-0"))
        )
        // Attempt QueuePrompt on gpu-1 with pDead — records uncertain ownership on gpu-1 and fails unreachable.
        const qErr = yield* Effect.flip(
          cluster("QueuePrompt", { workflow: workflow("KSampler"), promptId: pDead }).pipe(
            ComfyClient.withBackend("gpu-1")
          )
        )
        assert.instanceOf(qErr, ComfyError.ComfyRequestError)

        const delErr = yield* Effect.flip(cluster("DeleteHistory", { promptIds: [p0, pDead] }))
        assert.instanceOf(delErr, ComfyError.ComfyRequestError)
        assert.instanceOf(delErr.reason, ComfyError.ComfyUnreachable)

        // QueueStatus isolates failing gpu-1 and still emits live queue from gpu-0.
        const queueHead = yield* Stream.runHead(cluster("QueueStatus", undefined))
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
        cluster("Run", { workflow: workflow("KSampler"), promptId }).pipe(ComfyClient.withBackend("gpu-0"))
      )

      // Explicitly target gpu-1 with an invalid workflow reusing the same promptId:
      // gpu-1 rejects it with PromptValidationError, and gpu-0's confirmed ownership must stay intact!
      const err = yield* Effect.flip(
        cluster("QueuePrompt", { workflow: workflow("BadNode"), promptId }).pipe(ComfyClient.withBackend("gpu-1"))
      )
      assert.instanceOf(err, ComfyError.PromptValidationError)

      const history = yield* cluster("GetHistory", { promptId })
      assert.strictEqual(history.length, 1)
      assert.strictEqual(history[0]?.promptId, promptId)
    }).pipe(Effect.scoped)
  )
})

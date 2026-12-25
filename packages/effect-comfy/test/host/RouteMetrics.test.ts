/**
 * `comfy_host_routes_total` tells which backend did the work: one count for
 * each call the pool routes, on the backend that took it.
 */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Metric,
  MutableRef,
  Option,
  Order,
  Redacted,
  Result,
  Stream
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer
} from "effect/http"
import { ComfyClient, ComfyConnection, ComfySchema } from "../../src/index.ts"
import { HostObservability, MultiHost } from "../../src/host/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolHooks,
  PoolRouting,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const busyWorkflow = {
  "1": { class_type: "Busy", inputs: {} },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
}

const photo = { filename: "photo.png", subfolder: "", type: "input" } as const

// A fake that has `photo`, uploaded past the pool.
const makeFakeBackend = Effect.gen(function* () {
  const context = yield* Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer)))
  const { baseUrl } = Context.get(context, ComfyConnection.ComfyConnection)
  const own = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
  yield* own("UploadImage", { image: new Uint8Array([1, 2, 3]), filename: photo.filename })
  return { fake: Context.get(context, FakeComfy.Fake), baseUrl }
})

const timesQueued = (fake: FakeComfy.Fake["Service"]) => Effect.map(fake.posted("/prompt"), (posts) => posts.length)

interface PoolOptions {
  /** Hooks the metrics are recorded over. */
  readonly outer?: PoolHooks.PoolHooks["Service"]
}

// How gpu-0 refuses a prompt with a node class it does not have, which is
// the one refusal of ComfyUI's that sends a prompt to another backend.
const missingNode = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClientResponse.fromWeb(
    request,
    Response.json(
      { error: { type: "missing_node_type", message: "Node KSampler not found" }, node_errors: {} },
      { status: 400 }
    )
  )

// A pool of two backends whose router always prefers gpu-0, a client of it and
// a host in front of it, which share their storage. Requests to a backend in
// `down` get no answer. gpu-0 refuses prompts while it is `lacking` a node, and
// answers none while it is `stuck`, which `reached` tells of.
const poolOf = ({ outer }: PoolOptions = {}) =>
  Effect.gen(function* () {
    const first = yield* makeFakeBackend
    const second = yield* makeFakeBackend
    const down = MutableRef.make<ReadonlyArray<PoolSchema.BackendId>>([])
    const lacking = MutableRef.make(false)
    const stuck = MutableRef.make(false)
    const reached = yield* Deferred.make<void>()
    const throughNetwork = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.transform(client, (answer, request) => {
          const url = new URL(request.url)
          const backend = url.origin === first.baseUrl.origin ? gpu0 : gpu1
          if (Array.contains(MutableRef.get(down), backend)) {
            return Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, description: "connection reset" })
              })
            )
          }
          if (request.method !== "POST" || url.pathname !== "/api/prompt" || backend !== gpu0) {
            return answer
          }
          if (MutableRef.get(stuck)) {
            return Effect.andThen(Deferred.succeed(reached, undefined), Effect.never)
          }
          return MutableRef.get(lacking) ? Effect.succeed(missingNode(request)) : answer
        })
      )
    )
    const router = Layer.succeed(
      ComfyRouter.ComfyRouter,
      ComfyRouter.ComfyRouter.of({ route: () => Effect.succeed([gpu0, gpu1]) })
    )
    const metrics = HostObservability.layerMetrics.pipe(
      Layer.provide(outer === undefined ? Layer.empty : Layer.succeed(PoolHooks.PoolHooks, outer))
    )
    const backends = ComfyBackends.layer(
      { "gpu-0": { connection: { baseUrl: first.baseUrl } }, "gpu-1": { connection: { baseUrl: second.baseUrl } } },
      { healthCheckInterval: false }
    ).pipe(Layer.provide(throughNetwork))
    const host = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token, storage: "shared" }), {
      disableListenLog: true,
      disableLogger: true
    }).pipe(Layer.provideMerge(nodeHttpServer))
    const context = yield* Layer.build(
      Layer.merge(ComfyPool.layerClient({ storage: "shared" }), host).pipe(
        Layer.provideMerge(Layer.mergeAll(backends, PromptDirectory.layerMemory(), router)),
        Layer.provideMerge(metrics)
      )
    )
    const { address } = Context.get(context, HttpServer.HttpServer)
    assert("port" in address)
    return {
      pool: Context.get(context, ComfyPool.PoolClient),
      /** The status the host answers a request for `photo` with. */
      image: HttpClient.get(`http://127.0.0.1:${address.port}/images/${photo.filename}?type=${photo.type}`, {
        headers: { authorization: `Bearer ${Redacted.value(FakeComfy.token)}` }
      }).pipe(Effect.map((response) => response.status)),
      down,
      lacking,
      stuck,
      reached: Deferred.await(reached),
      /** How many prompts each backend was sent. */
      queued: Effect.all([timesQueued(first.fake), timesQueued(second.fake)])
    }
  })

/** What `comfy_host_routes_total` holds, one line for each series. */
const routes = Effect.map(Metric.snapshot, (metrics) =>
  Array.sort(
    Array.filterMap(metrics, (metric) =>
      metric.type === "Counter" && metric.id === HostObservability.metrics.routesTotal.id
        ? Result.succeed(
            `${metric.attributes?.["procedure"]} ${metric.attributes?.["backend"]} pinned=${metric.attributes?.["pinned"]}: ${metric.state.count}`
          )
        : Result.failVoid
    ),
    Order.String
  )
)

interface Sent {
  readonly procedure: string
  /** Makes the call, and says whether it succeeded. */
  readonly send: (pool: ComfyPool.PoolClient["Service"]) => Effect.Effect<boolean>
}

const reads: ReadonlyArray<Sent> = [
  { procedure: "GetObjectInfo", send: (pool) => Effect.isSuccess(pool("GetObjectInfo", {})) },
  { procedure: "ListWorkflows", send: (pool) => Effect.isSuccess(pool("ListWorkflows")) },
  { procedure: "GetImage", send: (pool) => Effect.isSuccess(pool("GetImage", photo)) },
  { procedure: "GetImageStream", send: (pool) => Effect.isSuccess(Stream.runDrain(pool("GetImageStream", photo))) }
]

const prompts: ReadonlyArray<Sent> = [
  {
    procedure: "QueuePrompt",
    send: (pool) => Effect.isSuccess(pool("QueuePrompt", { workflow: Samples.txt2img }))
  },
  {
    procedure: "Run",
    send: (pool) => Effect.isSuccess(Stream.runDrain(pool("Run", { workflow: Samples.txt2img })))
  }
]

const upload: Sent = {
  procedure: "UploadImage",
  send: (pool) => Effect.isSuccess(pool("UploadImage", { image: new Uint8Array([1]), filename: "other.png" }))
}

const pinnedRead: Sent = {
  procedure: "GetSystemStats",
  send: (pool) => Effect.isSuccess(pool("GetSystemStats").pipe(PoolRouting.withBackend(gpu1)))
}

// Every test counts in a registry of its own.
const counting = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(Effect.suspend(() => Effect.provideService(effect, Metric.MetricRegistry, new Map())))

layer(PlatformLayer)("comfy_host_routes_total", (it) => {
  it.effect.each([...reads, ...prompts, upload])(
    "counts $procedure once, on the backend it went to",
    ({ procedure, send }) =>
      Effect.gen(function* () {
        const { pool } = yield* poolOf()
        assert.isTrue(yield* send(pool))
        assert.deepStrictEqual(yield* routes, [`${procedure} gpu-0 pinned=false: 1`])
      }).pipe(counting)
  )

  it.effect.each([true, false])("counts a call to one backend once (answered: %s)", (answered) =>
    Effect.gen(function* () {
      const { down, pool } = yield* poolOf()
      MutableRef.set(down, answered ? [] : [gpu1])
      assert.strictEqual(yield* pinnedRead.send(pool), answered)
      assert.deepStrictEqual(yield* routes, ["GetSystemStats gpu-1 pinned=true: 1"])
    }).pipe(counting)
  )

  it.effect.each(reads)("counts $procedure on the backend that answered it after a failover", ({ procedure, send }) =>
    Effect.gen(function* () {
      const { down, pool } = yield* poolOf()
      MutableRef.set(down, [gpu0])
      assert.isTrue(yield* send(pool))
      assert.deepStrictEqual(yield* routes, [`${procedure} gpu-1 pinned=false: 1`])
    }).pipe(counting)
  )

  it.effect("counts an image the host serves on the backend that answered it after a failover", () =>
    Effect.gen(function* () {
      const { down, image } = yield* poolOf()
      MutableRef.set(down, [gpu0])
      assert.strictEqual(yield* image, 200)
      assert.deepStrictEqual(yield* routes, ["GetImage gpu-1 pinned=false: 1"])
    }).pipe(counting)
  )

  it.effect.each(prompts)("counts $procedure on the backend that took the prompt the first one refused", (sent) =>
    Effect.gen(function* () {
      const { lacking, pool, queued } = yield* poolOf()
      MutableRef.set(lacking, true)
      assert.isTrue(yield* sent.send(pool))
      assert.deepStrictEqual(yield* routes, [`${sent.procedure} gpu-1 pinned=false: 1`])
      assert.deepStrictEqual(yield* queued, [0, 1])
    }).pipe(counting)
  )

  it.effect.each(prompts)("counts $procedure on the backend it was sent to when the answer was lost", (sent) =>
    Effect.gen(function* () {
      const { down, pool, queued } = yield* poolOf()
      MutableRef.set(down, [gpu0])
      assert.isFalse(yield* sent.send(pool))
      assert.deepStrictEqual(yield* routes, [`${sent.procedure} gpu-0 pinned=false: 1`])
      assert.deepStrictEqual(yield* queued, [0, 0])
    }).pipe(counting)
  )

  it.effect.each(reads)("counts $procedure once, on the last backend tried, when none answers", ({ procedure, send }) =>
    Effect.gen(function* () {
      const { down, pool } = yield* poolOf()
      MutableRef.set(down, [gpu0, gpu1])
      assert.isFalse(yield* send(pool))
      assert.deepStrictEqual(yield* routes, [`${procedure} gpu-1 pinned=false: 1`])
    }).pipe(counting)
  )

  it.effect.each(prompts)("counts $procedure once when it is given up before the backend answers", (sent) =>
    Effect.gen(function* () {
      const { pool, reached, stuck } = yield* poolOf()
      MutableRef.set(stuck, true)
      const waiting = yield* Effect.forkChild(sent.send(pool))
      yield* reached
      assert.deepStrictEqual(yield* routes, [])
      yield* Fiber.interrupt(waiting)
      const counted = yield* Effect.repeat(routes, { until: (lines) => Array.isReadonlyArrayNonEmpty(lines) })
      assert.deepStrictEqual(counted, [`${sent.procedure} gpu-0 pinned=false: 1`])
    }).pipe(counting)
  )

  it.effect("counts a run when its prompt is queued, not when it ends", () =>
    Effect.gen(function* () {
      const { pool } = yield* poolOf()
      const counted = yield* pool("Run", { workflow: busyWorkflow }).pipe(
        Stream.filter((event) => ComfySchema.RunEvent.guards.Queued(event)),
        Stream.mapEffect(() => routes),
        Stream.runHead
      )
      assert.deepStrictEqual(counted, Option.some(["Run gpu-0 pinned=false: 1"]))
      // The run was given up while it was busy, which counts it no second time.
      assert.deepStrictEqual(yield* routes, ["Run gpu-0 pinned=false: 1"])
    }).pipe(counting)
  )
})

const allOf = ({ backendId, candidates, pinned, procedure }: PoolHooks.RouteDecision) =>
  `${procedure} ${backendId} of ${Array.join(candidates, ",")}${pinned ? " pinned" : ""}`

layer(PlatformLayer)("PoolHooks.onRouteSettled", (it) => {
  it.effect.each(prompts)("names the backend that took $procedure, after the decision and the failover", (sent) =>
    Effect.gen(function* () {
      const fired: Array<string> = []
      const { lacking, pool } = yield* poolOf({
        outer: {
          onRouteDecision: (decision) => Effect.sync(() => fired.push(`decided ${allOf(decision)}`)),
          onFailover: ({ from, to }) => Effect.sync(() => fired.push(`moved ${from} to ${to}`)),
          onRouteSettled: (decision) => Effect.sync(() => fired.push(`settled ${allOf(decision)}`))
        }
      })
      MutableRef.set(lacking, true)
      assert.isTrue(yield* sent.send(pool))
      assert.isTrue(yield* sent.send(pool))
      assert.isTrue(yield* pinnedRead.send(pool))
      const each = [
        `decided ${sent.procedure} gpu-0 of gpu-0,gpu-1`,
        "moved gpu-0 to gpu-1",
        `settled ${sent.procedure} gpu-1 of gpu-0,gpu-1`
      ]
      assert.deepStrictEqual(fired, [
        ...each,
        ...each,
        "decided GetSystemStats gpu-1 of gpu-1 pinned",
        "settled GetSystemStats gpu-1 of gpu-1 pinned"
      ])
    }).pipe(counting)
  )

  // The prompt is queued by the time the hook is called, so a caller told
  // anything else would send it again.
  for (const [how, broken] of [
    ["interrupts itself", Effect.interrupt],
    ["dies", Effect.die("a broken hook")]
  ] as const) {
    it.effect.each(prompts)(`leaves $procedure as it is when the hook ${how}`, (sent) =>
      Effect.gen(function* () {
        const { pool, queued } = yield* poolOf({ outer: { onRouteSettled: () => broken } })
        assert.isTrue(yield* sent.send(pool))
        assert.deepStrictEqual(yield* queued, [1, 0])
      }).pipe(counting)
    )
  }
})

/**
 * What the pool takes for a backend's GPU memory, from the devices ComfyUI
 * reports to the routing and the metrics that use it.
 */
import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Record, String } from "effect"
import { FetchHttpClient, HttpClient, HttpRouter, HttpServer } from "effect/http"
import { ComfyConnection } from "../../src/index.ts"
import { HostObservability } from "../../src/host/index.ts"
import { ComfyBackends, ComfyRouter, PoolError, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import cpuStats from "../fixtures/comfyui/0.48.0/system_stats.json" with { type: "json" }
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const cpu0 = PoolSchema.BackendId.make("cpu-0")
const cpu1 = PoolSchema.BackendId.make("cpu-1")
const gpu0 = PoolSchema.BackendId.make("gpu-0")

const GB = 1_000_000_000

const device = (type: string, vramTotal: number, vramFree: number, index: number | null = 0) => ({
  name: type,
  type,
  index,
  vram_total: vramTotal,
  vram_free: vramFree
})

const statsOf = (...devices: ReadonlyArray<ReturnType<typeof device>>) => ({ ...FakeComfy.systemStats, devices })

// Less free than the 17 GB of RAM the recorded CPU server has.
const smallGpu = statsOf(device("cuda", 12 * GB, 10 * GB))

// A pool of fakes answering `GET /system_stats` with these, by backend id.
const poolOf = Effect.fnUntraced(function* (stats: Readonly<Record<string, Readonly<Record<string, unknown>>>>) {
  const specs = yield* Effect.forEach(Record.toEntries(stats), ([id, systemStats]) =>
    Layer.build(FakeComfy.layerWith({ systemStats }).pipe(Layer.provide(nodeHttpServer))).pipe(
      Effect.map((fake) => {
        const { baseUrl } = Context.get(fake, ComfyConnection.ComfyConnection)
        return [id, { connection: { baseUrl } }] as const
      })
    )
  )
  return ComfyBackends.layer(Record.fromEntries(specs), { healthCheckInterval: false })
})

const backendsOf = (stats: Readonly<Record<string, Readonly<Record<string, unknown>>>>) =>
  Effect.gen(function* () {
    return Context.get(yield* Layer.build(yield* poolOf(stats)), ComfyBackends.ComfyBackends)
  })

const leastLoaded = Effect.map(Layer.build(ComfyRouter.layerLeastLoaded()), (context) =>
  Context.get(context, ComfyRouter.ComfyRouter)
)

const run: ComfyRouter.RoutingRequest = { procedure: "Run", kind: "write" }

layer(PlatformLayer)("a backend's GPU memory", (it) => {
  it.effect("is none on a server without a GPU, whose device reports the machine's RAM", () =>
    Effect.gen(function* () {
      const backends = yield* backendsOf({ "cpu-0": cpuStats })
      const { vramFree, vramTotal } = yield* backends.probe(cpu0)
      assert.deepStrictEqual({ vramTotal, vramFree }, { vramTotal: 0, vramFree: 0 })
    }).pipe(Effect.scoped)
  )

  // The types ComfyUI reports: `cuda` is AMD's ROCm too, `privateuseone` is
  // DirectML in the versions that had it, and `mps` is Apple's GPU, which
  // works in the machine's RAM.
  for (const type of ["cuda", "xpu", "npu", "mlu", "mps", "privateuseone"]) {
    it.effect(`is what a device of type ${type} reports`, () =>
      Effect.gen(function* () {
        const backends = yield* backendsOf({ "gpu-0": statsOf(device(type, 64 * GB, 48 * GB)) })
        const { vramFree, vramTotal } = yield* backends.probe(gpu0)
        assert.deepStrictEqual({ vramTotal, vramFree }, { vramTotal: 64 * GB, vramFree: 48 * GB })
      }).pipe(Effect.scoped)
    )
  }

  it.effect("is the sum of several GPUs, and unknown when ComfyUI reports no device", () =>
    Effect.gen(function* () {
      const backends = yield* backendsOf({
        "gpu-0": statsOf(device("cuda", 24 * GB, 20 * GB), device("cuda", 12 * GB, 4 * GB, 1)),
        "gpu-1": statsOf()
      })
      const both = yield* backends.probe(gpu0)
      assert.deepStrictEqual([both.vramTotal, both.vramFree], [36 * GB, 24 * GB])
      const none = yield* backends.probe(PoolSchema.BackendId.make("gpu-1"))
      assert.deepStrictEqual([none.vramTotal, none.vramFree], [undefined, undefined])
    }).pipe(Effect.scoped)
  )

  it.effect("sends work to an equally loaded GPU before a server without one, however much RAM that has", () =>
    Effect.gen(function* () {
      const backends = yield* backendsOf({ "cpu-0": cpuStats, "gpu-0": smallGpu })
      yield* Effect.forEach([cpu0, gpu0], (id) => backends.probe(id))
      const router = yield* leastLoaded
      assert.deepStrictEqual(yield* router.route(run, yield* backends.snapshots), [gpu0, cpu0])
    }).pipe(Effect.scoped)
  )

  it.effect("ranks a server without a GPU after one whose VRAM is not known yet", () =>
    Effect.gen(function* () {
      const backends = yield* backendsOf({ "cpu-0": cpuStats })
      const cpu = yield* backends.probe(cpu0)
      const { vramFree: _free, vramTotal: _total, ...unprobed } = cpu
      const router = yield* leastLoaded
      assert.deepStrictEqual(yield* router.route(run, [cpu, { ...unprobed, id: gpu0 }]), [gpu0, cpu0])
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a server without a GPU out of a call that needs free VRAM, and in every other", () =>
    Effect.gen(function* () {
      const backends = yield* backendsOf({ "cpu-0": cpuStats, "cpu-1": cpuStats, "gpu-0": smallGpu })
      yield* Effect.forEach([cpu0, cpu1, gpu0], (id) => backends.probe(id))
      const all = yield* backends.snapshots
      const idsFor = (minVramFree: number | undefined, among: typeof all) =>
        Effect.map(ComfyRouter.filterEligible({ ...run, minVramFree }, among), (found) =>
          Array.map(found, ({ id }) => id)
        )
      assert.deepStrictEqual(yield* idsFor(8 * GB, all), [gpu0])

      const onlyCpus = Array.filter(all, ({ id }) => id !== gpu0)
      assert.deepStrictEqual(yield* idsFor(undefined, onlyCpus), [cpu0, cpu1])
      const router = yield* leastLoaded
      assert.sameMembers([...(yield* router.route(run, onlyCpus))], [cpu0, cpu1])
      assert.instanceOf(yield* Effect.flip(idsFor(8 * GB, onlyCpus)), PoolError.NoAvailableBackend)
    }).pipe(Effect.scoped)
  )

  it.effect("has no metric for a server without a GPU", () =>
    Effect.gen(function* () {
      const pool = yield* poolOf({ "cpu-0": cpuStats, "gpu-0": smallGpu })
      const context = yield* Layer.build(
        HttpRouter.serve(HostObservability.layerPrometheus(), { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provideMerge(pool),
          Layer.provideMerge(nodeHttpServer)
        )
      )
      const backends = Context.get(context, ComfyBackends.ComfyBackends)
      yield* Effect.forEach([cpu0, gpu0], (id) => backends.probe(id))

      const { address } = Context.get(context, HttpServer.HttpServer)
      assert("port" in address)
      const scraped = yield* HttpClient.get(`http://127.0.0.1:${address.port}/metrics`).pipe(
        Effect.flatMap((response) => response.text),
        // The gauges follow the pool's changes on a fiber of their own.
        Effect.repeat({ until: (body) => String.includes(body, 'comfy_backend_vram_free_bytes{backend="gpu-0"}') })
      )
      assert.include(scraped, `comfy_backend_vram_free_bytes{backend="gpu-0"} ${10 * GB}`)
      assert.notInclude(scraped, 'comfy_backend_vram_free_bytes{backend="cpu-0"}')
      assert.include(scraped, 'comfy_backend_healthy{backend="cpu-0"} 1')
    }).pipe(Effect.scoped)
  )
})

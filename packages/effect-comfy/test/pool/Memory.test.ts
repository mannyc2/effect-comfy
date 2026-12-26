/**
 * What a pool takes for the memory of a backend's graphics cards, from what
 * ComfyUI says of its devices to where work goes.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer } from "effect"
import { ComfyRouter, PoolError, type PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import withoutGpu from "../fixtures/comfyui/0.48.0/system_stats.json" with { type: "json" }
import { gpu0, gpu1, gpu2, openPool, Platform } from "../pools.ts"

const GB = 1_000_000_000

const device = (type: string, total: number, free: number) => ({
  name: type,
  type,
  index: 0,
  vram_total: total * GB,
  vram_free: free * GB
})

const having = (...devices: ReadonlyArray<ReturnType<typeof device>>) => ({
  fake: { systemStats: { ...FakeComfy.systemStats, devices } }
})

// Recorded from a ComfyUI that runs on the processor, which has 17 GB of RAM.
const cpu = { fake: { systemStats: withoutGpu } }
const smallCard = having(device("cuda", 12, 10))

const leastLoaded = Effect.map(Layer.build(ComfyRouter.layerLeastLoaded()), (context) =>
  Context.get(context, ComfyRouter.ComfyRouter)
)

const run: ComfyRouter.RoutingRequest = { procedure: "Run", kind: "write" }

const idsOf = (backends: ReadonlyArray<PoolSchema.BackendSnapshot>) => Array.map(backends, ({ id }) => id)

layer(Platform)("The graphics memory of a backend", (test) => {
  test.effect.each<
    readonly [of: string, backend: typeof smallCard | typeof cpu, total: number | undefined, free: number | undefined]
  >([
    // ComfyUI lists the processor as a device, with the machine's RAM.
    ["none on a machine without a card", cpu, 0, 0],
    ["not known when ComfyUI lists no device", having(), undefined, undefined],
    ["the sum of several cards", having(device("cuda", 24, 20), device("cuda", 12, 4)), 36 * GB, 24 * GB],
    // `cuda` is AMD's ROCm too, `privateuseone` is DirectML in the versions that had it, and `mps` is Apple's.
    ...Array.map(["cuda", "xpu", "npu", "mlu", "mps", "privateuseone"], (type) => {
      const of = `that of a device of type ${type}`
      return [of, having(device(type, 64, 48)), 64 * GB, 48 * GB] as const
    })
  ])("is %s", ([, backend, total, free]) =>
    Effect.gen(function* () {
      const { backends } = yield* openPool([backend])
      const { vramFree, vramTotal } = yield* backends.probe(gpu0)
      assert.deepStrictEqual([vramTotal, vramFree], [total, free])
    })
  )

  test.effect("sends work to a machine without a card last, however much RAM that has", () =>
    Effect.gen(function* () {
      const { backends } = yield* openPool([cpu, smallCard, smallCard])
      const { route } = yield* leastLoaded
      yield* backends.probe(gpu0)
      const [first, second] = yield* backends.snapshots
      assert(first !== undefined && second !== undefined)
      // As healthy as the first, but not heard of its memory yet.
      const unknown = { ...second, health: first.health }
      assert.deepStrictEqual(yield* route(run, [first, unknown]), [gpu1, gpu0])
      yield* Effect.forEach([gpu1, gpu2], (id) => backends.probe(id))
      assert.strictEqual(Array.lastNonEmpty(yield* route(run, yield* backends.snapshots)), gpu0)
    })
  )

  test.effect("keeps a machine without a card out of what needs some of it, and of nothing else", () =>
    Effect.gen(function* () {
      const { backends } = yield* openPool([cpu, cpu, smallCard])
      yield* Effect.forEach([gpu0, gpu1, gpu2], (id) => backends.probe(id))
      const all = yield* backends.snapshots
      const big = { ...run, minVramFree: 8 * GB }
      assert.deepStrictEqual(idsOf(yield* ComfyRouter.filterEligible(big, all)), [gpu2])
      const withoutCards = Array.filter(all, ({ id }) => id !== gpu2)
      assert.deepStrictEqual(idsOf(yield* ComfyRouter.filterEligible(run, withoutCards)), [gpu0, gpu1])
      const refused = yield* Effect.flip(ComfyRouter.filterEligible(big, withoutCards))
      assert.instanceOf(refused, PoolError.NoAvailableBackend)
    })
  )
})

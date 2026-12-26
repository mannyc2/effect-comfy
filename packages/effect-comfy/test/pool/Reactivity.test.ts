/** What a pool tells those who read of its ComfyUIs: when to read again. */
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Queue, Record, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { ComfyRpcs, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { listen } from "../listen.ts"
import { down, up } from "../network.ts"
import { gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"
import { bytesOf } from "../uploads.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const { allReactivityKeys, ReactivityKeys } = ComfyRpcs
const { assets, assetTags, connection, history, objectInfo, queue, systemStats, vram } = ReactivityKeys

const keeping = { fake: { assets: true, assetHashing: true } }
const idOf = (n: number) => ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)
const promptIds = [idOf(1), idOf(2)]

const upload = ({ pool }: Pick<Pool, "pool">) =>
  pool("UploadAsset", { content: bytesOf("a cat"), filename: "cat.txt", tags: ["input"] })

/** A pool that asks its one backend nothing. */
const unasked = [
  { "gpu-0": { connection: { baseUrl: new URL("http://comfy.test") } } },
  { healthCheckInterval: false, initialProbe: false }
] as const

layer(Platform)("Those who read of a pool's ComfyUIs", (test) => {
  test.effect.each<
    readonly [
      write: string,
      call: (opened: Pool, id: ComfySchema.AssetId) => Effect.Effect<unknown, { readonly name: string }>,
      keys: ReadonlyArray<string>
    ]
  >([
    [
      "UploadImage",
      ({ pool }) => pool("UploadImage", { image: FakeComfy.imageBytes, filename: "a.png" }),
      [objectInfo, assets, assetTags]
    ],
    ["UploadAsset", (opened) => upload(opened), [assets, assetTags, objectInfo]],
    ["UpdateAsset", ({ pool }, id) => pool("UpdateAsset", { id, name: "tom.txt" }), [assets, assetTags]],
    [
      "UpdateAsset of a client of one ComfyUI",
      ({ comfy }, id) => comfy("UpdateAsset", { id, name: "tom.txt" }),
      [assets, assetTags]
    ],
    ["DeleteAsset", ({ pool }, id) => pool("DeleteAsset", { id }), [assets, assetTags]],
    ["FreeMemory", ({ pool }) => PoolRouting.withBackend(pool("FreeMemory", {}), gpu1), [systemStats, vram]],
    // Done on both backends, and told once.
    ["CancelQueued", ({ pool }) => pool("CancelQueued", { promptIds }), [queue]],
    ["DeleteHistory", ({ pool }) => pool("DeleteHistory", { promptIds }), [history]]
  ])("read again once after %s", ([, call, keys]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([keeping, keeping])
      const { id } = yield* upload(opened)
      const { woken } = yield* listen(opened.backends.reactivity, allReactivityKeys)
      yield* call(opened, id)
      assert.deepStrictEqual(yield* woken, Record.fromEntries(Array.map(keys, (key) => [key, 1] as const)))
    })
  )

  test.effect("read everything again when the socket of a backend opens, and what a run changes after one", () =>
    Effect.gen(function* () {
      const { backends, fakes, pool } = yield* openPool([keeping, keeping])
      const refreshed = yield* Queue.unbounded<void>()
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          backends.reactivity.registerUnsafe([ReactivityKeys.workflows], () => {
            Queue.offerUnsafe(refreshed, undefined)
          })
        ),
        (unregister) => Effect.sync(unregister)
      )
      const { woken } = yield* listen(backends.reactivity, allReactivityKeys)
      const run = Stream.runDrain(PoolRouting.withBackend(pool("Run", { workflow: workflow("KSampler") }), gpu1))
      yield* run
      yield* Queue.take(refreshed)
      yield* woken
      yield* run
      assert.deepStrictEqual(yield* woken, { [queue]: 2, [history]: 1, [assets]: 1, [assetTags]: 1 })

      yield* TestClock.adjust("1 second")
      yield* fakes[1]!.dropSockets
      yield* Queue.take(refreshed)
      assert.deepStrictEqual(
        yield* woken,
        Record.fromEntries(Array.map(allReactivityKeys, (key) => [key, key === connection ? 2 : 1] as const))
      )
    })
  )

  test.effect("read everything again when a backend that was down answers a probe", () =>
    Effect.gen(function* () {
      const { backends, healthChanges, reach } = yield* openPool([{}, {}], { unhealthyThreshold: 1 })
      const { woken } = yield* listen(backends.reactivity, allReactivityKeys)
      yield* backends.probe(gpu1)
      yield* reach(gpu1, down)
      yield* backends.probe(gpu1)
      assert.deepStrictEqual(yield* woken, {})
      yield* reach(gpu1, up)
      yield* backends.probe(gpu1)
      assert.deepStrictEqual(yield* healthChanges, [
        [gpu1, "Unknown", "Healthy"],
        [gpu1, "Healthy", "Unhealthy"],
        [gpu1, "Unhealthy", "Healthy"]
      ])
      assert.deepStrictEqual(yield* woken, Record.fromEntries(Array.map(allReactivityKeys, (key) => [key, 1] as const)))
    })
  )

  test.effect.each([
    ["layer", ComfyBackends.layer(...unasked)],
    ["layerDynamic", ComfyBackends.layerDynamic(...unasked)]
  ] as const)("hear of it from the program's own Reactivity, with ComfyBackends.%s", ([, backends]) =>
    Effect.gen(function* () {
      const context = yield* Layer.build(Layer.merge(backends, Reactivity.layer))
      assert.strictEqual(
        Context.get(context, ComfyBackends.ComfyBackends).reactivity,
        Context.get(context, Reactivity.Reactivity)
      )
    })
  )
})

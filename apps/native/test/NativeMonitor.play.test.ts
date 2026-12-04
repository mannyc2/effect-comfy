import { CancelQueued, ClearQueue } from "@effect-comfy/console-data"
import { fakeDataLayer, p2, sampleQueue, sampleStats } from "@effect-comfy/console-data/testing"
import { TestDevice } from "@effect/ui-native/testing"
import { assert, describe, it, layer } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Locator, Play, Scene, TestHost } from "effect/ui/testing"
import type { ComfySchema } from "effect-comfy"
import { NativeMonitorNoDeps } from "../src/index.ts"

const appleStats: ComfySchema.SystemStats = {
  ...sampleStats,
  devices: [
    {
      name: "Apple M3 Max",
      type: "mps",
      index: 0,
      vram_total: 48 * 1024 ** 3,
      vram_free: 36 * 1024 ** 3
    }
  ]
}

const FakeNativeEnv = Layer.mergeAll(TestHost.layer(), TestDevice.layer("ios"), fakeDataLayer({ stats: appleStats }))

layer(FakeNativeEnv, { buildPerTest: true })("NativeMonitor Play (Fabric / macOS / iOS / Android)", (test) => {
  test.effect("renders Fabric views, switches tabs on press, and dispatches shared commands", () =>
    Effect.gen(function* () {
      const play = yield* Play.make(NativeMonitorNoDeps, {})

      yield* play.expect(Locator.text("effect-comfy Native")).toExist()
      yield* play.expect(Locator.text("1 running, 1 pending")).toExist()
      yield* play.expect(Locator.text("#1 p1")).toExist()

      // Press System tab.
      yield* play.fire(Locator.testId("tab-system"), "press", { x: 10, y: 10 })
      yield* play.expect(Locator.text("Apple M3 Max (mps): 36 GiB / 48 GiB free")).toExist()

      // Press Queue tab, then Interrupt button.
      yield* play.fire(Locator.testId("tab-queue"), "press", { x: 10, y: 10 })
      yield* play.fire(Locator.testId("btn-interrupt"), "press", { x: 10, y: 10 })
      yield* play.expect(Locator.text("Interrupted running prompt")).toExist()
    })
  )
})

describe("NativeMonitor Scene", () => {
  it.effect("dispatches CancelQueued and ClearQueue via Pressable", () =>
    Effect.gen(function* () {
      const s = yield* Scene.make(NativeMonitorNoDeps, {})
      s.loaded("stats", appleStats).loaded("queue", sampleQueue)

      s.fire(Locator.testId("btn-cancel-p2"), "press", { x: 5, y: 5 }).expectExact(CancelQueued)
      assert.deepStrictEqual(s.pending[0]?.command.args, { promptIds: [p2] })
      s.resolve(CancelQueued, undefined).expect(Locator.text("Cancelled p2")).toExist()

      s.fire(Locator.testId("btn-clear"), "press", { x: 5, y: 5 })
        .expectExact(ClearQueue)
        .resolve(ClearQueue, undefined)
        .expect(Locator.text("Cleared pending queue"))
        .toExist()
    })
  )
})

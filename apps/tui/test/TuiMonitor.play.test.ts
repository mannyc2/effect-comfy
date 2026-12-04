import { fakeDataLayer, sampleQueue, sampleStats } from "@effect-comfy/console-data/testing"
import { OpenTuiPlay, TestOpenTuiEvents } from "@effect/ui-opentui/testing"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Layer, Predicate } from "effect"
import { Locator, Scene, TestHost } from "effect/ui/testing"
import { TuiMonitorNoDeps } from "../src/index.ts"

const FakeTuiEnv = Layer.mergeAll(TestHost.layer(), TestOpenTuiEvents.layer, fakeDataLayer())

layer(FakeTuiEnv, { buildPerTest: true })("TuiMonitor Play (FFI-free OpenTUI)", (test) => {
  test.effect("drives tabs, shared commands, head title, and quit via terminal keyboard shortcuts", () =>
    Effect.gen(function* () {
      const play = yield* OpenTuiPlay.make(TuiMonitorNoDeps, {})
      const host = yield* TestOpenTuiEvents.TestOpenTuiHost

      yield* play.expect(Locator.text("1 running, 1 pending")).toExist()
      yield* play.expect(Locator.text("  #1 p1")).toExist()
      assert.strictEqual(play.root.head().title, "ComfyUI Queue (2)")

      // Shortcut `2` switches to System tab.
      yield* play.pressKey("2")
      yield* play.expect(Locator.text("  RTX 4090 (cuda): 18 GiB / 24 GiB free")).toExist()
      assert.strictEqual(play.root.head().title, "ComfyUI System")

      // Shortcut `1` returns to Queue tab; `i` interrupts; `q` quits OpenTUI.
      yield* play.pressKey("1")
      yield* play.pressKey("i")
      yield* play.expect(Locator.text("Interrupted running prompt")).toExist()

      yield* play.pressKey("q")
      assert.isTrue(Array.some(host.actions, (action) => Predicate.isTagged(action, "Quit")))
    })
  )
})

describe("TuiMonitor Scene", () => {
  it.effect("selects pending rows and switches tabs via mouse clicks", () =>
    Effect.gen(function* () {
      const s = yield* Scene.make(TuiMonitorNoDeps, {})
      s.loaded("stats", sampleStats).loaded("queue", sampleQueue)

      s.expect(Locator.text("1 running, 1 pending")).toExist()

      s.fire(Locator.text("  #2 p2"), "mousedown")
      s.expect(Locator.text("> #2 p2")).toExist()

      s.fire(Locator.text("[2] System"), "mousedown")
      s.expect(Locator.text("OS: posix | Python 3.12.4 | ComfyUI 0.46.4")).toExist()
    })
  )
})

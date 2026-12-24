import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Head, Query } from "effect/ui"
import { Story } from "effect/ui/testing"
import { ComfyError, QueueState } from "effect-comfy"
import {
  CancelQueued,
  ClearQueue,
  ConsoleMonitorLogic,
  ConsoleMonitorMessage,
  formatBytes,
  formatQueueSummary,
  imageUrl,
  InterruptPrompt,
  LiveQueue,
  previewUrl
} from "../src/index.ts"
import { p1, p2, sampleQueue, sampleStats } from "../src/testing/index.ts"

describe("ConsoleMonitorLogic", () => {
  it.effect("switches tabs, updates head title, and runs interrupt command without any host", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ConsoleMonitorLogic, {})
      s.loaded("stats", sampleStats).loaded("queue", sampleQueue)

      assert.strictEqual(s.model.tab, "queue")
      assert.strictEqual(
        Head.merge({
          entries: ConsoleMonitorLogic.head?.(s.model, s.current.props, s.results) ?? [],
          children: []
        }).title,
        "ComfyUI Queue (2)"
      )

      s.send(ConsoleMonitorMessage.SelectedTab({ tab: "system" }))
      assert.strictEqual(s.model.tab, "system")
      assert.strictEqual(
        Head.merge({
          entries: ConsoleMonitorLogic.head?.(s.model, s.current.props, s.results) ?? [],
          children: []
        }).title,
        "ComfyUI System"
      )

      s.send(ConsoleMonitorMessage.SelectedTab({ tab: "queue" }))
        .send(ConsoleMonitorMessage.RequestedInterrupt())
        .expectExact(InterruptPrompt)
      assert.deepStrictEqual(s.pending[0]?.command.args, { target: { promptId: p1 } })
      assert.strictEqual(s.model.busyAction, "interrupt")

      s.resolve(InterruptPrompt, undefined)
      assert.isNull(s.model.busyAction)
      assert.strictEqual(s.model.notice, "Interrupted running prompt")
      assert.isNull(s.model.error)
    })
  )

  it.effect("interrupts whatever runs when the queue shows no prompt, or several, as running", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ConsoleMonitorLogic, {})
      const interrupted = () => {
        s.send(ConsoleMonitorMessage.RequestedInterrupt()).expectExact(InterruptPrompt)
        const args = s.pending[0]?.command.args
        s.resolve(InterruptPrompt, undefined)
        return args
      }
      s.loaded("stats", sampleStats).loaded("queue", QueueState.fromQueue({ running: [], pending: [] }))
      assert.deepStrictEqual(interrupted(), { target: { any: true } })
      const running = [
        { promptId: p1, queueNumber: 1 },
        { promptId: p2, queueNumber: 2 }
      ]
      s.loaded("queue", QueueState.fromQueue({ running, pending: [] }))
      assert.deepStrictEqual(interrupted(), { target: { any: true } })

      // Once the queue cannot be read, the prompt it last showed may be over.
      s.loaded("queue", sampleQueue)
      assert.deepStrictEqual(interrupted(), { target: { promptId: p1 } })
      s.loadFailed("queue", new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable() }))
      assert.deepStrictEqual(interrupted(), { target: { any: true } })
    })
  )

  it.effect("cancels the selected or first pending prompt and surfaces typed request errors", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ConsoleMonitorLogic, {})
      s.loaded("stats", sampleStats).loaded("queue", sampleQueue)

      // Cancelling without an explicit selection targets the first pending entry.
      s.send(ConsoleMonitorMessage.RequestedCancelSelected()).expectExact(CancelQueued)
      assert.deepStrictEqual(s.pending[0]?.command.args, { promptIds: [p2] })
      s.fail(
        CancelQueued,
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ComfyUnreachable()
        })
      )
      assert.isNull(s.model.busyAction)
      assert.strictEqual(s.model.error, "ComfyUI server is unreachable")

      // Explicit selection + clear queue.
      s.send(ConsoleMonitorMessage.SelectedPrompt({ promptId: p2 }))
      assert.strictEqual(s.model.selectedPromptId, p2)

      s.send(ConsoleMonitorMessage.RequestedClearPending()).expectExact(ClearQueue).resolve(ClearQueue, undefined)
      assert.isNull(s.model.selectedPromptId)
      assert.strictEqual(s.model.notice, "Cleared pending queue")
    })
  )

  it("applies optimistic patches for CancelQueued and ClearQueue", () => {
    const cancelCommand = CancelQueued.make({ promptIds: [p2] })
    const afterCancel = Query.applyPatches(cancelCommand.optimistic, LiveQueue, {}, sampleQueue)
    assert.strictEqual(afterCancel.running.length, 1)
    assert.strictEqual(afterCancel.pending.length, 0)
    assert.strictEqual(afterCancel.remaining, 1)

    const clearCommand = ClearQueue.make({})
    const afterClear = Query.applyPatches(clearCommand.optimistic, LiveQueue, {}, sampleQueue)
    assert.strictEqual(afterClear.pending.length, 0)
    assert.strictEqual(afterClear.remaining, 1)
  })

  it("formats memory, queue summaries, and media proxy URLs", () => {
    assert.strictEqual(formatBytes(0), "0 B")
    assert.strictEqual(formatBytes(512), "512 B")
    assert.strictEqual(formatBytes(24 * 1024 ** 3), "24 GiB")
    assert.strictEqual(formatBytes(Math.round(1.5 * 1024 ** 3)), "1.5 GiB")
    assert.strictEqual(formatQueueSummary(sampleQueue), "1 running, 1 pending")
    assert.strictEqual(imageUrl({ filename: "out.png", subfolder: "", type: "output" }), "/images/out.png")
    assert.strictEqual(
      imageUrl({ filename: "my photo.png", subfolder: "sub", type: "temp" }),
      "/images/my%20photo.png?subfolder=sub&type=temp"
    )
    assert.strictEqual(previewUrl(p1, 3), "/previews/p1?v=3")
  })
})

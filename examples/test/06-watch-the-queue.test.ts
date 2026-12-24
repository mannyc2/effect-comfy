import { assert, layer } from "@effect/vitest"
import { Effect, Fiber, Layer, Queue, Stream, String } from "effect"
import { ComfyClient } from "effect-comfy"
import { watchQueue } from "../src/06-watch-the-queue.ts"
import { FakeComfy, FakeComfyLive } from "./fake.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive))

// The fake holds a prompt with a `Waits` node in the queue until `release`,
// and one with a `Busy` node running until `release` or an interrupt.
const waiting = { "1": { class_type: "Waits", inputs: {} } }
const busy = { "1": { class_type: "Busy", inputs: {} } }

const isLast = (line: string) => String.endsWith(line, "done") || String.endsWith(line, "interrupted")

layer(Env, { buildPerTest: true })("06-watch-the-queue", (it) => {
  it.effect("shows the queue as it changes, and follows each prompt to its end", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const lines = yield* Queue.unbounded<string>()
      const watching = yield* watchQueue.pipe(
        Stream.takeUntil((line) => isLast(line)),
        Stream.runForEach((line) => Queue.offer(lines, line)),
        Effect.forkScoped
      )
      yield* comfy("QueuePrompt", { workflow: waiting })
      // Let the prompt run once the watcher follows it.
      yield* Effect.repeat(Queue.take(lines), { until: (line) => String.endsWith(line, "queued") })
      yield* fake.release
      yield* Fiber.join(watching)
      const seen = yield* Queue.takeAll(lines)
      assert.includeMembers(seen, ["  started", "  running node 3", "  done"])
    }).pipe(Effect.scoped)
  )

  it.effect("shows the running prompt, and how it ended when someone interrupts it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const lines = yield* Queue.unbounded<string>()
      const watching = yield* watchQueue.pipe(
        Stream.takeUntil((line) => isLast(line)),
        Stream.runForEach((line) => Queue.offer(lines, line)),
        Effect.forkScoped
      )
      const { queueNumber, promptId } = yield* comfy("QueuePrompt", { workflow: busy })
      yield* Effect.repeat(Queue.take(lines), { until: (line) => line === `running #${queueNumber}, 0 pending` })
      yield* comfy("Interrupt", { promptId })
      yield* Fiber.join(watching)
      assert.include(yield* Queue.takeAll(lines), "  interrupted")
    }).pipe(Effect.scoped)
  )
})

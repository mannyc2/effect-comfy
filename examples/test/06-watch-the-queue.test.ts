import { assert, layer } from "@effect/vitest"
import { Effect, Fiber, Layer, Queue, Stream, String } from "effect"
import { ComfyClient } from "effect-comfy"
import { watchQueue } from "../src/06-watch-the-queue.ts"
import { FakeComfy, FakeComfyLive } from "./fake.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive))

// The fake holds a prompt with a `Waits` node in the queue until `release`.
const waiting = { "1": { class_type: "Waits", inputs: {} } }

layer(Env, { buildPerTest: true })("06-watch-the-queue", (it) => {
  it.effect("shows the queue as it changes, and follows each prompt to its end", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const lines = yield* Queue.unbounded<string>()
      const watching = yield* watchQueue.pipe(
        Stream.takeUntil((line) => String.endsWith("done")(line)),
        Stream.runForEach((line) => Queue.offer(lines, line)),
        Effect.forkScoped
      )
      yield* comfy("QueuePrompt", { workflow: waiting })
      // Let the prompt run once the watcher follows it.
      yield* Effect.repeat(Queue.take(lines), { until: (line) => String.endsWith("queued")(line) })
      yield* fake.release
      yield* Fiber.join(watching)
      const seen = yield* Queue.takeAll(lines)
      assert.includeMembers(seen, ["  started", "  running node 3", "  done"])
    }).pipe(Effect.scoped)
  )
})

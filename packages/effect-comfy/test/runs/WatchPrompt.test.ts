/** Following a prompt that someone else queued, or an earlier call. */
import { assert, layer } from "@effect/vitest"
import { Effect, Queue, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import * as Network from "../network.ts"
import { cancelled, Env, inBackground, names, nothingCancelled, untilIdle, workflow } from "../runs.ts"

layer(Env, { buildPerTest: true })("WatchPrompt", (it) => {
  it.effect("follows a queued prompt to its end, with its events", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      const watch = yield* inBackground(comfy("WatchPrompt", { promptId: queued.promptId }))
      assert.deepStrictEqual(
        yield* Queue.take(watch),
        ComfySchema.RunEvent.cases.Queued.make({ ...queued, found: true })
      )
      yield* (yield* FakeComfy.Fake).release
      const events = names(yield* Queue.collect(watch))
      assert.deepStrictEqual([events[0], events.at(-1)], ["Started", "Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("ends with a prompt of another client, though ComfyUI sends this one none of its events", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { comfy: other } = yield* Network.cuttable
      const { promptId } = yield* other("QueuePrompt", { workflow: workflow("Waits") })
      const watch = yield* inBackground(comfy("WatchPrompt", { promptId }))
      yield* Queue.take(watch)
      yield* (yield* FakeComfy.Fake).release
      assert.deepStrictEqual(names(yield* Queue.collect(watch)), ["Succeeded"])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt running when it stops", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { promptId } = yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      yield* Stream.runDrain(Stream.take(comfy("WatchPrompt", { promptId }), 1))
      yield* (yield* FakeComfy.Fake).release
      yield* untilIdle(comfy)
      assert.deepStrictEqual(names(yield* Stream.runCollect(comfy("WatchPrompt", { promptId }))), ["Succeeded"])
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
    })
  )

  it.effect("fails for a prompt ComfyUI does not have", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      assert.deepStrictEqual(
        yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId }))),
        new ComfyError.PromptNotFound({ promptId })
      )
    })
  )

  it.effect("fails once the prompt is taken off the queue, and so does the run that queued it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { comfy: other } = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = yield* inBackground(comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* Queue.take(run)
      const watch = yield* inBackground(other("WatchPrompt", { promptId }))
      yield* Queue.take(watch)
      yield* other("CancelQueued", { promptIds: [promptId] })
      const missing = new ComfyError.PromptNotFound({ promptId })
      // The watch asks at every queue change, since its prompt sends it no events.
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(watch)), missing)
      // The run gets its prompt's events, so it asks once 5 seconds pass without any.
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Effect.flip(Queue.collect(run)), missing)
    }).pipe(Effect.scoped)
  )
})

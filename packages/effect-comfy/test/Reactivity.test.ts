import { assert, layer } from "@effect/vitest"
import { Array, Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { ComfyClient, ComfyEvents, ComfyRpcs, ComfySchema } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { EditorWorkflow } from "../src/workflow/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"

const ReactiveEnv = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(Layer.mergeAll(FakeComfyNode, Reactivity.layer))
)

const workflow = {
  "3": { class_type: "KSampler", inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

layer(ReactiveEnv, { buildPerTest: true })("Reactivity and Events", (it) => {
  it.effect("invalidates Reactivity keys on every write handler", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const reactivity = yield* Reactivity.Reactivity
      const counts = new Map<string, number>()
      const unregisters = Array.map(
        [
          ComfyRpcs.ReactivityKeys.queue,
          ComfyRpcs.ReactivityKeys.history,
          ComfyRpcs.ReactivityKeys.workflows,
          ComfyRpcs.ReactivityKeys.systemStats,
          ComfyRpcs.ReactivityKeys.objectInfo
        ],
        (key) =>
          reactivity.registerUnsafe([key], () => {
            counts.set(key, (counts.get(key) ?? 0) + 1)
          })
      )
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const unregister of unregisters) {
            unregister()
          }
        })
      )

      const countOf = (key: string) => Effect.sync(() => counts.get(key) ?? 0)

      yield* comfy("QueuePrompt", { workflow })
      assert.isAtLeast(yield* countOf(ComfyRpcs.ReactivityKeys.queue), 1)

      const queueBefore = yield* countOf(ComfyRpcs.ReactivityKeys.queue)
      yield* comfy("ClearQueue", undefined)
      assert.strictEqual(yield* countOf(ComfyRpcs.ReactivityKeys.queue), queueBefore + 1)

      const histBefore = yield* countOf(ComfyRpcs.ReactivityKeys.history)
      yield* comfy("ClearHistory", undefined)
      assert.strictEqual(yield* countOf(ComfyRpcs.ReactivityKeys.history), histBefore + 1)

      const statsBefore = yield* countOf(ComfyRpcs.ReactivityKeys.systemStats)
      yield* comfy("FreeMemory", {})
      assert.strictEqual(yield* countOf(ComfyRpcs.ReactivityKeys.systemStats), statsBefore + 1)

      const infoBefore = yield* countOf(ComfyRpcs.ReactivityKeys.objectInfo)
      yield* comfy("UploadImage", { image: new Uint8Array([1, 2, 3]), filename: "note.png" })
      assert.strictEqual(yield* countOf(ComfyRpcs.ReactivityKeys.objectInfo), infoBefore + 1)

      const wfBefore = yield* countOf(ComfyRpcs.ReactivityKeys.workflows)
      const savedPath = ComfySchema.WorkflowPath.make("reactive.json")
      const editor = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
      yield* comfy("SaveWorkflow", { path: savedPath, workflow: editor })
      assert.strictEqual(yield* countOf(ComfyRpcs.ReactivityKeys.workflows), wfBefore + 1)
      yield* comfy("DeleteWorkflow", { path: savedPath })
      assert.strictEqual(yield* countOf(ComfyRpcs.ReactivityKeys.workflows), wfBefore + 2)
    }).pipe(Effect.scoped)
  )

  it.effect("streams server events through Events, filtering previews unless asked", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const readyWithout = yield* Deferred.make<void>()
      const readyWith = yield* Deferred.make<void>()
      const seenWithout = yield* Queue.unbounded<ComfyEvents.ServerEvent>()
      const seenWith = yield* Queue.unbounded<ComfyEvents.ServerEvent>()
      const watch = (previews: boolean, ready: Deferred.Deferred<void>, seen: Queue.Queue<ComfyEvents.ServerEvent>) =>
        comfy("Events", previews ? { previews: true } : {}).pipe(
          Stream.tap((event) =>
            ComfyEvents.ServerEvent.guards.Status(event) ? Deferred.succeed(ready, undefined) : Effect.void
          ),
          Stream.runForEach((event) => Queue.offer(seen, event)),
          Effect.forkScoped
        )
      const withoutFiber = yield* watch(false, readyWithout, seenWithout)
      const withFiber = yield* watch(true, readyWith, seenWith)
      yield* Effect.all([Deferred.await(readyWithout), Deferred.await(readyWith)], { concurrency: 2 })
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow, previews: true }))
      assert.isDefined(outputs["9"])
      yield* Fiber.interrupt(withoutFiber)
      yield* Fiber.interrupt(withFiber)
      const eventsWithout = yield* Queue.takeAll(seenWithout)
      const eventsWith = yield* Queue.takeAll(seenWith)
      assert.isTrue(Array.some(eventsWithout, (event) => ComfyEvents.ServerEvent.guards.ExecutionStart(event)))
      assert.isFalse(Array.some(eventsWithout, (event) => ComfyEvents.ServerEvent.guards.Preview(event)))
      assert.isTrue(Array.some(eventsWith, (event) => ComfyEvents.ServerEvent.guards.Preview(event)))
    }).pipe(Effect.scoped)
  )

  it.effect("gives a custom node's own messages, a chat's and progress text through Events, in order", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { cases, guards } = ComfyEvents.ServerEvent
      const events = yield* Stream.toQueue(comfy("Events", {}), { capacity: "unbounded" })
      // The connection's first events: `Connected`, `Status` and `FeatureFlags`.
      yield* Stream.fromQueue(events).pipe(
        Stream.takeUntil((event) => guards.FeatureFlags(event)),
        Stream.runDrain
      )
      const monitor = { cpu_utilization: 12.5, gpus: [{ vram_used: 1024 }] }
      yield* fake.send("crystools.monitor", monitor)
      yield* fake.send("chat.input_closed", { prompt_id: "p", request_id: "r", node_id: "3" })
      yield* fake.sendProgressText("9", "Status: Queued", "p")
      yield* fake.sendProgressText("9", "Status: Queued")
      yield* fake.send("status", { status: { exec_info: { queue_remaining: 7 } } })
      assert.deepStrictEqual(yield* Queue.take(events), cases.Other.make({ type: "crystools.monitor", data: monitor }))
      const promptId = ComfySchema.PromptId.make("p")
      assert.deepStrictEqual(
        yield* Queue.take(events),
        cases.ChatInputClosed.make({ promptId, requestId: "r", node: "3" })
      )
      const text = { node: "9", text: "Status: Queued" }
      assert.deepStrictEqual(yield* Queue.take(events), cases.ProgressText.make({ promptId, ...text }))
      assert.deepStrictEqual(yield* Queue.take(events), cases.ProgressText.make({ promptId: undefined, ...text }))
      assert.deepStrictEqual(yield* Queue.take(events), cases.Status.make({ queueRemaining: 7 }))
    }).pipe(Effect.scoped)
  )
})

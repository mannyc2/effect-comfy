/** What becomes of the prompt of a run that stops before it ends: cancelled, or left for whoever can find it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, MutableRef, Queue, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import * as Network from "../network.ts"
import { cancelled, Env, inBackground, names, nothingCancelled, postedIds, untilIdle, workflow } from "../runs.ts"

type PromptId = ComfySchema.PromptId

const pendingIds = (comfy: ComfyClient.ComfyClient["Service"]) =>
  Effect.map(comfy("GetQueue"), ({ pending }) => Array.map(pending, ({ promptId }) => promptId))

layer(Env, { buildPerTest: true })("A run that its caller stops", (it) => {
  it.effect.each<
    readonly [
      when: string,
      classType: string,
      seen: ReadonlyArray<string>,
      asked: (promptId: PromptId) => Effect.Success<typeof cancelled>
    ]
  >([
    [
      "interrupts its prompt once it runs",
      "Busy",
      ["Queued 0", "Started"],
      (promptId) => ({ interrupted: [{ prompt_id: promptId }], deleted: [] })
    ],
    [
      "takes its prompt off the queue before it runs",
      "Waits",
      ["Queued 0"],
      (promptId) => ({ interrupted: [], deleted: [{ delete: [promptId] }] })
    ]
  ])("%s", ([, classType, seen, asked]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const run = comfy("Run", { workflow: workflow(classType), promptId })
      assert.deepStrictEqual(names(yield* Stream.runCollect(Stream.take(run, seen.length))), seen)
      yield* untilIdle(comfy)
      assert.deepStrictEqual(yield* cancelled, asked(promptId))
      const history = yield* comfy("GetHistory", { promptId })
      assert.isTrue(Array.every(history, (entry) => ComfySchema.HistoryEntry.guards.Interrupted(entry)))
    })
  )

  it.effect("cancels nothing once its prompt is over, or when it was never queued", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* Effect.forEach(["KSampler", "Fails", "BadNode", "KSampler"], (classType) =>
        Effect.exit(Stream.runDrain(comfy("Run", { workflow: workflow(classType) })))
      )
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
    })
  )
})

layer(Env, { buildPerTest: true })("A run that fails while its prompt may run", (it) => {
  it.effect("takes the prompt off the queue when nobody can find it", () =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      // The look for the prompt fails too, and the cancelling that follows gets through.
      const looks = MutableRef.make(0)
      yield* network.reach({
        http: ({ path }) =>
          path === "/api/prompt" || MutableRef.getAndIncrement(looks) === 0
            ? Network.proxyError(504, { reaches: true })
            : Network.passes,
        sockets: true
      })
      const failed = yield* Effect.flip(Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits") })))
      assert.instanceOf(failed, ComfyError.ComfyRequestError)
      assert.strictEqual(failed.status, 504)
      // The caller never got an id to find the prompt by.
      assert.deepStrictEqual(yield* cancelled, { interrupted: [], deleted: [{ delete: yield* postedIds }] })
      assert.deepStrictEqual(yield* pendingIds(yield* ComfyClient.ComfyClient), [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a prompt that an earlier try queued, when it fails before it posts", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = Stream.runDrain(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      // The retry's look at the queue is refused for good, by a proxy that
      // wants a login. The queue answers after that, so a cancel would land.
      const reads = MutableRef.make(0)
      yield* network.reach({
        http: (request) =>
          request.path === "/api/queue" && MutableRef.getAndIncrement(reads) === 0
            ? Network.proxyError(401)
            : Network.passes,
        sockets: true
      })
      const failed = yield* Effect.flip(run)
      assert.instanceOf(failed, ComfyError.ComfyRequestError)
      assert.strictEqual(failed.status, 401)
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
      assert.deepStrictEqual(yield* pendingIds(comfy), [promptId])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a prompt that another client queued under its id", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      const run = yield* inBackground(network.comfy("Run", { workflow: workflow("Waits"), promptId }))
      assert.deepStrictEqual(yield* Queue.take(run), ComfySchema.RunEvent.cases.Queued.make({ ...queued, found: true }))
      // Its next look at the prompt fails for good.
      yield* network.reach({ http: Network.only("/api/queue", Network.proxyError(404)), sockets: true })
      yield* TestClock.adjust("5 seconds")
      assert.instanceOf(yield* Effect.flip(Queue.collect(run)), ComfyError.ComfyRequestError)
      assert.deepStrictEqual(yield* cancelled, nothingCancelled)
      assert.deepStrictEqual(yield* pendingIds(comfy), [promptId])
    }).pipe(Effect.scoped)
  )
})

/** The order in which the fake runs its prompts, and what takes one off its queue or stops it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, MutableRef, References, Scheduler } from "effect"
import { HttpClientRequest } from "effect/http"
import { ComfySchema } from "../../../src/index.ts"
import { FakeComfy } from "../../../src/testing/index.ts"
import { node, save } from "../nodes.ts"
import { type Answer, ask, ending, historyIds, pending, post, queue, running, serverError } from "./routes.ts"

const busy = { "1": node("Busy") }
const plain = { "1": save("0") }

// The ids of the prompts that wait.
const waiting = Effect.map(pending, (items) => Array.map(items, ([, id]) => id))

layer(FakeComfy.layerClient, { buildPerTest: true })("The queue", (it) => {
  it.effect("runs the least number first, and is listed as Python's heap holds it", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const first = yield* running(busy)
      // Pushed in this order, the last one goes up before the second.
      const queued = yield* Effect.forEach([{}, {}, { front: true }, { number: "1.5" }], (order) =>
        Effect.tap(ComfySchema.randomPromptId, (id) => ask(post("/prompt", { prompt: plain, prompt_id: id, ...order })))
      )
      const [a, b, c, d] = queued
      assert.deepStrictEqual<ReadonlyArray<unknown>>(
        Array.map(yield* pending, ([number, id]) => [number, id]),
        [
          [-3, c],
          [1.5, d],
          [1, a],
          [2, b]
        ]
      )
      yield* fake.release
      yield* Effect.forEach(queued, (id) => ending(id))
      assert.deepStrictEqual<ReadonlyArray<unknown>>(yield* historyIds(), [first, c, a, d, b])
    })
  )

  it.effect("loses one prompt for each id deleted, though two have it", () =>
    Effect.gen(function* () {
      const held = yield* queue({ "1": node("Waits") })
      const twice = yield* queue(plain)
      yield* ask(post("/prompt", { prompt: plain, prompt_id: twice }))
      yield* ask(post("/queue", { delete: [twice, "unknown"] }))
      assert.deepStrictEqual<ReadonlyArray<unknown>>(yield* waiting, [held, twice])
      yield* ask(post("/queue", { delete: [twice, twice] }))
      assert.deepStrictEqual<ReadonlyArray<unknown>>(yield* waiting, [held])
    })
  )

  it.effect("goes on to the next prompt once one that waits is deleted", () =>
    Effect.gen(function* () {
      const held = yield* queue({ "1": node("Waits") })
      const next = yield* queue(plain)
      yield* ask(post("/queue", { delete: [held] }))
      assert.strictEqual(yield* ending(next), "succeeded")
      assert.deepStrictEqual<ReadonlyArray<unknown>>(yield* historyIds(), [next])
    })
  )
})

const interrupt = HttpClientRequest.post("/interrupt")

layer(FakeComfy.layerClient, { buildPerTest: true })("POST /interrupt", (it) => {
  // As ComfyUI reads the body: one that is not JSON is `{}`, and an id that Python takes as false is none.
  it.effect.each<readonly [what: string, request: HttpClientRequest.HttpClientRequest]>([
    ["an empty object", post("/interrupt", {})],
    ["a null id", post("/interrupt", { prompt_id: null })],
    ["an empty id", post("/interrupt", { prompt_id: "" })],
    ["an id of 0", post("/interrupt", { prompt_id: 0 })],
    ["text", HttpClientRequest.bodyText(interrupt, "stop")],
    ["no body", interrupt]
  ])("stops the prompt that runs when sent %s", ([, request]) =>
    Effect.gen(function* () {
      const promptId = yield* running(busy)
      assert.deepStrictEqual(yield* ask(request), [200, ""])
      assert.strictEqual(yield* ending(promptId), "interrupted")
    })
  )

  it.effect("stops the prompt whose id it is sent", () =>
    Effect.gen(function* () {
      const promptId = yield* running(busy)
      assert.deepStrictEqual(yield* ask(post("/interrupt", { prompt_id: promptId })), [200, ""])
      assert.strictEqual(yield* ending(promptId), "interrupted")
    })
  )

  it.effect.each<readonly [what: string, bodyFor: (promptId: string) => unknown, answer: Answer]>([
    ["another prompt's id", () => ({ prompt_id: "00000000-0000-4000-8000-000000000000" }), [200, ""]],
    ["an id that is a number", () => ({ prompt_id: 1 }), [200, ""]],
    ["its id in a list", (promptId) => ({ prompt_id: [promptId] }), [200, ""]],
    // Python's `get` raises on JSON that is not an object.
    ["a list", (promptId) => [{ prompt_id: promptId }], serverError],
    ["null", () => null, serverError],
    ["a string", () => "stop", serverError]
  ])("stops nothing when sent %s", ([, bodyFor, answer]) =>
    Effect.gen(function* () {
      const promptId = yield* running(busy)
      assert.deepStrictEqual(yield* ask(post("/interrupt", bodyFor(promptId))), answer)
      yield* (yield* FakeComfy.Fake).release
      assert.strictEqual(yield* ending(promptId), "succeeded")
    })
  )

  it.effect("is forgotten as the next prompt starts, when none runs", () =>
    Effect.gen(function* () {
      yield* ask(post("/interrupt", {}))
      assert.strictEqual(yield* ending(yield* queue(plain)), "succeeded")
    })
  )
})

// Every fiber of the fake yields after 16 steps rather than 2048, so that a
// request comes between the steps of the prompt it runs, as when the server is busy.
const interleaved = FakeComfy.layerClient.pipe(Layer.provide(Layer.succeed(References.MaxOpsBeforeYield, 16)))

layer(interleaved)("An interrupt between two steps of a prompt", (it) => {
  it.effect("stops it, however soon after its start it comes", () =>
    Effect.gen(function* () {
      const endings = yield* Effect.forEach(Array.range(1, 5), () =>
        Effect.flatMap(running(busy), (promptId) =>
          Effect.andThen(ask(post("/interrupt", { prompt_id: promptId })), ending(promptId))
        )
      )
      assert.deepStrictEqual(
        endings,
        Array.makeBy(5, () => "interrupted")
      )
    })
  )
})

layer(Layer.empty)("The fake's worker", (it) => {
  // Counts what its fibers schedule. Under `Atom.runtime`, which never yields
  // to the event loop, a worker that wakes itself would hang the whole run,
  // past vitest's own timeout.
  it.effect("does nothing while no prompt comes", () =>
    Effect.gen(function* () {
      const scheduled = MutableRef.make(0)
      const scheduler = new Scheduler.MixedScheduler("async", (task) => {
        MutableRef.increment(scheduled)
        const handle = setImmediate(task)
        return () => clearImmediate(handle)
      })
      const turn = Effect.callback<void>((resume) => {
        const handle = setImmediate(() => resume(Effect.void))
        return Effect.sync(() => clearImmediate(handle))
      })
      const turns = Effect.repeat(turn, { times: 50 })
      yield* Effect.provideService(Layer.build(FakeComfy.layerClient), Scheduler.Scheduler, scheduler)
      yield* turns
      const settled = MutableRef.get(scheduled)
      assert.isAbove(settled, 0)
      yield* turns
      assert.strictEqual(MutableRef.get(scheduled), settled)
    })
  )
})

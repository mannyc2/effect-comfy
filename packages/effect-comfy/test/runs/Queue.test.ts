/** ComfyUI's queue: reading it, following it, and what each write asks of ComfyUI. */
import { assert, layer } from "@effect/vitest"
import { Effect, Queue } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import * as Network from "../network.ts"
import { Env, inBackground, posted, workflow } from "../runs.ts"

type Client = ComfyClient.ComfyClient["Service"]

const promptIdOf = (id: string) => ComfySchema.PromptId.make(id)
const [a, b] = [promptIdOf("a"), promptIdOf("b")]

layer(Env, { buildPerTest: true })("A write to the queue, the history or the memory", (it) => {
  it.effect.each<
    readonly [
      call: string,
      write: (comfy: Client) => Effect.Effect<unknown, ComfyError.ComfyRequestError>,
      path: string,
      body: unknown
    ]
  >([
    ["CancelQueued", (comfy) => comfy("CancelQueued", { promptIds: [a, b] }), "/queue", { delete: ["a", "b"] }],
    ["ClearQueue", (comfy) => comfy("ClearQueue"), "/queue", { clear: true }],
    ["Interrupt of a prompt", (comfy) => comfy("Interrupt", { promptId: a }), "/interrupt", { prompt_id: "a" }],
    [
      "Interrupt of a prompt, with any left undefined",
      (comfy) => comfy("Interrupt", { promptId: b, any: undefined }),
      "/interrupt",
      { prompt_id: "b" }
    ],
    ["Interrupt of any prompt", (comfy) => comfy("Interrupt", { any: true }), "/interrupt", {}],
    [
      "Interrupt of any prompt, with promptId left undefined",
      (comfy) => comfy("Interrupt", { any: true, promptId: undefined }),
      "/interrupt",
      {}
    ],
    ["FreeMemory", (comfy) => comfy("FreeMemory", {}), "/free", { unload_models: true, free_memory: true }],
    [
      "FreeMemory that keeps the models",
      (comfy) => comfy("FreeMemory", { unloadModels: false }),
      "/free",
      { unload_models: false, free_memory: true }
    ],
    ["DeleteHistory", (comfy) => comfy("DeleteHistory", { promptIds: [a] }), "/history", { delete: ["a"] }],
    ["ClearHistory", (comfy) => comfy("ClearHistory"), "/history", { clear: true }]
  ])("sends ComfyUI's own request: %s", ([, write, path, body]) =>
    Effect.gen(function* () {
      yield* write(yield* ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* posted(path), [body])
    })
  )
})

layer(Env, { buildPerTest: true })("The queue", (it) => {
  it.effect("lists prompts in the order they run, though ComfyUI sends a heap", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const queue = (queueNumber: number) => comfy("QueuePrompt", { workflow: workflow("Waits"), queueNumber })
      const [third, first, second] = yield* Effect.all([queue(9), queue(1), queue(4)])
      assert.deepStrictEqual(yield* comfy("GetQueue"), { running: [], pending: [first, second, third] })
    })
  )

  it.effect("is sent by QueueStatus at once, and again as it changes", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const queues = yield* inBackground(comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      const seen = yield* Effect.repeat(Queue.take(queues), { until: ({ running }) => running.length > 0 })
      assert.deepStrictEqual(seen, { running: [queued], pending: [] })
      assert.deepStrictEqual(yield* comfy("GetQueue"), seen)
      yield* (yield* FakeComfy.Fake).release
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
    }).pipe(Effect.scoped)
  )

  it.effect("is read by QueueStatus without a socket, until ComfyUI has not answered for 30 seconds", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const network = yield* Network.cuttable
      const queues = yield* inBackground(network.comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      yield* network.reach({ http: Network.passes, sockets: false })
      yield* (yield* FakeComfy.Fake).dropSockets
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
      yield* network.reach(Network.down)
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(queues)),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
    }).pipe(Effect.scoped)
  )
})

import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Fiber, MutableRef, type Scope, Stream } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { type PoolError, PoolRouting } from "../../src/pool/index.ts"
import { down, passes, up } from "../network.ts"
import { gpu0, gpu1, openPool } from "../pools.ts"
import { queuedOn } from "../uploads.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>
type Again = Effect.Success<Pool["start"]>

const promptId = ComfySchema.PromptId.make("0b8f7c1e-3a52-4f0e-8f8c-5a1d9b7e6c24")

const sent = { workflow: { "1": { class_type: "Busy", inputs: {} } }, promptId }

const isQueued = (event: ComfySchema.RunEvent) => ComfySchema.RunEvent.guards.Queued(event)

layer(NodeSocket.layerWebSocketConstructor)("A pool of a program that starts again", (test) => {
  test.effect.each<readonly [call: string, send: (pool: Pool["pool"]) => Effect.Effect<boolean>]>([
    ["QueuePrompt", (pool) => Effect.isSuccess(pool("QueuePrompt", sent))],
    ["Run", (pool) => Effect.isSuccess(Stream.runHead(Stream.filter(pool("Run", sent), (event) => isQueued(event))))]
  ])("does not have a prompt made twice that %s sends again, however soon", ([, send]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", sent), gpu1)
      const again = yield* opened.start
      assert.isTrue(yield* send(again.pool))
      const made = yield* Effect.forEach(opened.fakes, (fake) => fake.submittedWorkflows)
      assert.deepStrictEqual(
        Array.map(made, (workflows) => workflows.length),
        [0, 1]
      )
    })
  )

  test.effect.each<
    readonly [when: string, meanwhile: (again: Again) => Effect.Effect<void, PoolError.UnknownBackend, Scope.Scope>]
  >([
    [
      "a page follows the queue, whose WebSocket is open by then",
      ({ pool, untilHealth }) =>
        Effect.andThen(Effect.forkScoped(Stream.runDrain(pool("QueueStatus"))), untilHealth(gpu1, "Healthy"))
    ],
    ["the backend that has it is draining", ({ backends }) => backends.drain(gpu1)]
  ])("does not have it made twice while %s", ([, meanwhile]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", sent), gpu1)
      const again = yield* opened.start
      yield* meanwhile(again)
      yield* again.pool("QueuePrompt", sent)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
    })
  )

  test.effect("asks each backend once for the prompts it has, which says nothing of its health", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1], unhealthyThreshold: 1 })
      const asked = MutableRef.make<ReadonlyArray<string>>([])
      yield* opened.reach(gpu0, down)
      yield* opened.reach(gpu1, {
        ...up,
        http: ({ path }) => {
          MutableRef.update(asked, (paths) => Array.append(paths, path))
          return passes
        }
      })
      const queue = Effect.flatMap(ComfySchema.randomPromptId, (id) =>
        opened.pool("QueuePrompt", { ...sent, promptId: id })
      )
      yield* Effect.exit(queue)
      yield* opened.reach(gpu0, up)
      yield* Effect.all([queue, queue, queue], { concurrency: 3 })
      assert.deepStrictEqual(yield* queuedOn(opened), [3, 0])
      assert.deepStrictEqual(MutableRef.get(asked), ["/api/queue"])
    })
  )

  test.effect("finds a run from before, and follows it to its end", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", sent), gpu1)
      const again = yield* opened.start
      const run = yield* Effect.forkScoped(Stream.runCollect(again.pool("WatchPrompt", { promptId })))
      yield* again.until(gpu1, ({ connection }) => connection !== undefined)
      yield* opened.fakes[1]!.release
      assert.isTrue(Array.some(yield* Fiber.join(run), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
    })
  )
})

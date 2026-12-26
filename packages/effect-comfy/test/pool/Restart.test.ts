import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Fiber, Stream } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { PoolRouting } from "../../src/pool/index.ts"
import { gpu0, gpu1, openPool } from "../pools.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const promptId = ComfySchema.PromptId.make("0b8f7c1e-3a52-4f0e-8f8c-5a1d9b7e6c24")

const sent = { workflow: { "1": { class_type: "Busy", inputs: {} } }, promptId }

const isQueued = (event: ComfySchema.RunEvent) => ComfySchema.RunEvent.guards.Queued(event)

layer(NodeSocket.layerWebSocketConstructor)("A pool of a program that starts again", (test) => {
  test.effect.each<readonly [call: string, send: (pool: Pool["pool"]) => Effect.Effect<boolean>]>([
    ["QueuePrompt", (pool) => Effect.isSuccess(pool("QueuePrompt", sent))],
    ["Run", (pool) => Effect.isSuccess(Stream.runHead(Stream.filter(pool("Run", sent), (event) => isQueued(event))))]
  ])("does not have a prompt made twice that %s sends again, once it has checked its backends", ([, send]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", sent), gpu1)
      const again = yield* opened.start
      yield* Effect.forEach([gpu0, gpu1], (id) => again.backends.probe(id))
      assert.isTrue(yield* send(again.pool))
      const made = yield* Effect.forEach(opened.fakes, (fake) => fake.submittedWorkflows)
      assert.deepStrictEqual(
        Array.map(made, (workflows) => workflows.length),
        [0, 1]
      )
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

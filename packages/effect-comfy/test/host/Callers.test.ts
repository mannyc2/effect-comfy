/** What becomes of a prompt when the one who asked a host of several ComfyUIs for it goes away. */
import { assert, layer } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { Socket } from "effect/socket"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { PoolRouting } from "../../src/pool/index.ts"
import { openPoolHost } from "../hosts.ts"
import { breakableSockets } from "../network.ts"
import { gpu1, openPool, Platform } from "../pools.ts"
import { stoppedOnceStarted, workflow } from "../runs.ts"

const promptId = ComfySchema.PromptId.make("6a1f0f5e-8c4e-4d0a-9d3c-0e7a5b1c2d3e")
const run = { workflow: workflow("Busy"), promptId }

layer(Platform)("A run whose caller goes away", (test) => {
  test.effect.each([
    ["without circuit breakers", {}],
    ["with circuit breakers", { circuitBreaker: {} }]
  ] as const)("goes on when the network took them, on a pool %s", ([, setup]) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}], setup)
      const host = yield* openPoolHost(pool)
      const sockets = yield* breakableSockets
      const comfy = yield* Effect.provideService(host.poolClient(), Socket.WebSocketConstructor, sockets.constructor)
      const following = yield* Effect.forkScoped(
        Effect.exit(Stream.runDrain(comfy("Run", run).pipe(PoolRouting.withBackend("gpu-1"))))
      )
      yield* pool.until(gpu1, ({ queueRunning }) => queueRunning === 1)
      yield* sockets.cut
      yield* Fiber.join(following)
      yield* pool.fakes[1]!.release
      const made = yield* ComfySchema.outputsOf((yield* host.poolClient())("WatchPrompt", { promptId }))
      assert.lengthOf(ComfySchema.imagesOf(made), 1)
    }).pipe(Effect.scoped)
  )

  test.effect.each([
    ["without circuit breakers", {}],
    ["with circuit breakers", { circuitBreaker: {} }]
  ] as const)("is cancelled when they stopped it, on a pool %s", ([, setup]) =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openPoolHost(yield* openPool([{}, {}], setup))).poolClient()
      yield* stoppedOnceStarted(comfy("Run", run).pipe(PoolRouting.withBackend("gpu-1")))
      const ended = yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId })))
      assert.instanceOf(ended, ComfyError.RunInterrupted)
    }).pipe(Effect.scoped)
  )
})

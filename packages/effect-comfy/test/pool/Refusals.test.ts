import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, Layer, type Scope } from "effect"
import { FetchHttpClient } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { PoolError, PoolRouting } from "../../src/pool/index.ts"
import { down } from "../network.ts"
import { gpu0, gpu1, openPool } from "../pools.ts"

const Platform = Layer.merge(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

type Pool = Effect.Success<ReturnType<typeof openPool>>

const workflow = { "1": { class_type: "Waits", inputs: {} } }

const drain =
  (...ids: ReadonlyArray<typeof gpu0>) =>
  ({ backends }: Pool) =>
    Effect.forEach(ids, (id) => backends.drain(id))

const trip =
  (...ids: ReadonlyArray<typeof gpu0>) =>
  ({ backends, reach, until }: Pool) =>
    Effect.forEach(ids, (id) =>
      Effect.andThen(
        Effect.andThen(reach(id, down), backends.probe(id)),
        until(id, ({ circuit }) => circuit === "Open")
      )
    )

const fill =
  (...ids: ReadonlyArray<typeof gpu0>) =>
  ({ backends }: Pool) =>
    Effect.forEach(ids, (id) => backends.reserve(id))

layer(Platform)("A call that no backend can take", (test) => {
  test.effect.each<
    readonly [
      name: string,
      pinned: boolean,
      arrange: (
        pool: Pool
      ) => Effect.Effect<unknown, PoolError.UnknownBackend | PoolError.NoAvailableBackend, Scope.Scope>,
      backendIds: ReadonlyArray<string>,
      message: string
    ]
  >([
    [
      "is meant for one that drains",
      true,
      drain(gpu0),
      [gpu0],
      "The ComfyUI backend gpu-0, the only one that can take this call, is currently draining"
    ],
    [
      "is meant for one with its circuit open",
      true,
      trip(gpu0),
      [gpu0],
      "The ComfyUI backend gpu-0, the only one that can take this call, is currently unhealthy"
    ],
    [
      "is meant for one that is full",
      true,
      fill(gpu0),
      [gpu0],
      "The ComfyUI backend gpu-0, the only one that can take this call, has reached its queue limit (1)"
    ],
    [
      "finds all of them draining",
      false,
      drain(gpu0, gpu1),
      [gpu0, gpu1],
      "Every ComfyUI backend that can take this call is currently draining"
    ],
    [
      "finds all of them with their circuit open",
      false,
      trip(gpu0, gpu1),
      [gpu0, gpu1],
      "Every ComfyUI backend that can take this call is currently unhealthy"
    ],
    [
      "finds all of them full",
      false,
      fill(gpu0, gpu1),
      [gpu0, gpu1],
      "Every ComfyUI backend that can take this call has reached its queue limit (1)"
    ]
  ])("says so when it %s", ([, pinned, arrange, backendIds, message]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 1 }, { maxQueueDepth: 1 }], {
        breaker: { tripPolicy: CircuitBreaker.consecutive(1) }
      })
      yield* arrange(opened)
      const call = opened.pool("QueuePrompt", { workflow })
      const refused = yield* Effect.flip(pinned ? PoolRouting.withBackend(call, gpu0) : call)
      assert.instanceOf(refused, PoolError.NoAvailableBackend)
      assert.strictEqual(refused.message, message)
      assert.deepStrictEqual(refused.backendIds, backendIds)
    })
  )
})

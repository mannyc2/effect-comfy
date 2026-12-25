import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Fiber, Stream } from "effect"
import * as Net from "../../src/lab/Network.ts"

const near = "gpu-0:8188"
const far = "gpu-1:8188"
const { Plugged, Pulled } = Net.Traffic.cases

describe("Network", () => {
  it.effect("tells who begins to listen which cables are out by then, and then each one that moves", () =>
    Effect.gen(function* () {
      const { plug, pull, traffic } = yield* Net.Network
      yield* pull(near)
      yield* pull(far)
      yield* plug(far)
      const noted = yield* Effect.forkChild(Stream.runCollect(Stream.take(traffic, 3)), { startImmediately: true })
      yield* pull(far)
      yield* plug(near)
      assert.deepStrictEqual(
        Array.map(yield* Fiber.join(noted), (each) => each.traffic),
        [Pulled.make({ host: near }), Pulled.make({ host: far }), Plugged.make({ host: near })]
      )
    }).pipe(Effect.provide(Net.layer()))
  )

  it.effect("has nothing to tell of a cable that is as someone wants it", () =>
    Effect.gen(function* () {
      const { plug, pull, traffic } = yield* Net.Network
      const noted = yield* Effect.forkChild(Stream.runCollect(Stream.take(traffic, 2)), { startImmediately: true })
      yield* plug(near)
      yield* pull(near)
      yield* pull(near)
      yield* plug(near)
      assert.deepStrictEqual(
        Array.map(yield* Fiber.join(noted), (each) => each.traffic),
        [Pulled.make({ host: near }), Plugged.make({ host: near })]
      )
    }).pipe(Effect.provide(Net.layer()))
  )
})

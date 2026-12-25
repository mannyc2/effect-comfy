import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Ref } from "effect"
import { TestClock } from "effect/testing"
import { chunk, DidNotLoad } from "../../src/app/chunk.ts"
import { once } from "../../src/app/once.ts"

describe("once", () => {
  it.effect("runs when it is first asked for, and then never again", () =>
    Effect.gen(function* () {
      const runs = yield* Ref.make(0)
      const asked = yield* once(Ref.updateAndGet(runs, (n) => n + 1))
      assert.strictEqual(yield* Ref.get(runs), 0)
      assert.deepStrictEqual(yield* Effect.all([asked, asked, asked], { concurrency: "unbounded" }), [1, 1, 1])
    })
  )

  it.effect("goes on for the others when the first who asked leaves", () =>
    Effect.gen(function* () {
      const asked = yield* once(Effect.delay(Effect.succeed("loaded"), "1 second"))
      const first = yield* Effect.forkChild(asked, { startImmediately: true })
      const second = yield* Effect.forkChild(asked, { startImmediately: true })
      yield* Fiber.interrupt(first)
      yield* TestClock.adjust("1 second")
      assert.strictEqual(yield* Fiber.join(second), "loaded")
    })
  )

  it.effect("tries again after a failure", () =>
    Effect.gen(function* () {
      const tries = yield* Ref.make(0)
      const asked = yield* once(
        Effect.flatMap(
          Ref.updateAndGet(tries, (n) => n + 1),
          (n) => chunk(() => (n === 1 ? Promise.reject(new DOMException("offline")) : Promise.resolve("loaded")))
        )
      )
      assert.instanceOf(yield* Effect.flip(asked), DidNotLoad)
      assert.strictEqual(yield* asked, "loaded")
      assert.strictEqual(yield* asked, "loaded")
    })
  )
})

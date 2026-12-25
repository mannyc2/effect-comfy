import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Predicate, Ref, Stream } from "effect"
import { DidNotLoad } from "../../src/app/chunk.ts"
import * as Bench from "../../src/lab/bench.ts"

/** Labs that write down what they are told, each under its number. */
const labs = Effect.gen(function* () {
  const told: Array<string> = []
  const made = yield* Ref.make(0)
  const bench = yield* Bench.make<void, string>(
    Effect.map(
      Ref.updateAndGet(made, (n) => n + 1),
      (n) => ({
        run: () => Stream.sync(() => `run ${n} after ${Array.join(told, ", ")}`),
        move: (server, isIn) => Effect.sync(() => void told.push(`${isIn ? "plug" : "pull"} ${server} of ${n}`))
      })
    )
  )
  return { bench, told }
})

describe("Bench", () => {
  it.effect("has a new lab for each run, with the cables as they were", () =>
    Effect.gen(function* () {
      const { bench, told } = yield* labs
      yield* bench.move(0, false)
      yield* bench.move(2, false)
      yield* bench.move(0, true)
      assert.deepStrictEqual(told, [])
      assert.deepStrictEqual(yield* Stream.runCollect(bench.run()), ["run 1 after pull 2 of 1"])
      yield* bench.move(2, true)
      yield* bench.move(1, false)
      told.length = 0
      assert.deepStrictEqual(yield* Stream.runCollect(bench.run()), ["run 2 after pull 1 of 2"])
    })
  )

  it.effect("says why there is no lab, and makes one the next time", () =>
    Effect.gen(function* () {
      const tries = yield* Ref.make(0)
      const bench = yield* Bench.make<void, string>(
        Effect.flatMap(
          Ref.updateAndGet(tries, (n) => n + 1),
          (n) =>
            n === 1
              ? Effect.fail(new DidNotLoad({ cause: "offline" }))
              : Effect.succeed({ run: () => Stream.make("ran"), move: () => Effect.void })
        )
      )
      assert.isTrue(Predicate.isTagged(yield* Effect.flip(Stream.runCollect(bench.run())), "DidNotLoad"))
      assert.deepStrictEqual(yield* Stream.runCollect(bench.run()), ["ran"])
    })
  )
})

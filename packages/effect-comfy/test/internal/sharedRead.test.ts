/** One read of ComfyUI's queue for all who ask at about the same time (`internal/sharedRead.ts`). */
import { assert, describe, it } from "@effect/vitest"
import { Array, Duration, Effect, Fiber, Ref } from "effect"
import { TestClock } from "effect/testing"
import { makeSharedRead } from "../../src/internal/sharedRead.ts"
import { inTime } from "../network.ts"

const second = Effect.delay(Effect.void, "1 second")

/** Shares reads that give their number, each after `takes`, and begins the first of them half a second ago. */
const begin = Effect.fnUntraced(function* <E = never>(
  takes: (number: number) => Effect.Effect<void, E> = () => second
) {
  const reads = yield* Ref.make(0)
  const read = Effect.tap(
    Ref.updateAndGet(reads, (count) => count + 1),
    (number) => takes(number)
  )
  const { begun, newerThan } = yield* makeSharedRead(read, Duration.seconds(5))
  const askKnowing = (known: number) => Effect.map(newerThan(known), ({ value }) => value)
  const ask = Effect.flatMap(begun, (known) => askKnowing(known))
  const first = yield* Effect.forkScoped(ask)
  yield* TestClock.adjust("500 millis")
  return { ask, askKnowing, first, reads: Ref.get(reads) }
})

/** What a hundred are given who ask now. */
const hundred = <A, E>(ask: Effect.Effect<A, E>) => inTime(Effect.all(Array.replicate(ask, 100), { concurrency: 100 }))

describe("makeSharedRead", () => {
  it.effect("gives all who ask during a read the next one, as the one on its way may be too old", () =>
    Effect.gen(function* () {
      const { ask, first, reads } = yield* begin()
      assert.deepStrictEqual(yield* hundred(ask), Array.replicate(2, 100))
      assert.strictEqual(yield* Fiber.join(first), 1)
      assert.strictEqual(yield* reads, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("fails all who waited for a read that failed, and reads again for the next", () =>
    Effect.gen(function* () {
      const { ask, askKnowing, reads } = yield* begin((number) =>
        Effect.andThen(second, number === 2 ? Effect.fail("refused") : Effect.void)
      )
      assert.deepStrictEqual(yield* hundred(Effect.flip(ask)), Array.replicate("refused", 100))
      assert.strictEqual(yield* reads, 2)
      // It has heard nothing since the first one began, and ComfyUI may be back.
      assert.strictEqual(yield* inTime(askKnowing(1)), 3)
    }).pipe(Effect.scoped)
  )

  it.effect("reads anew for those who waited for one that was interrupted", () =>
    Effect.gen(function* () {
      const { askKnowing, first, reads } = yield* begin()
      const [given] = yield* Effect.all([hundred(askKnowing(0)), Fiber.interrupt(first)], { concurrency: 2 })
      assert.deepStrictEqual(given, Array.replicate(2, 100))
      assert.strictEqual(yield* reads, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("gives what the next one gives when one hangs, to who began it too", () =>
    Effect.gen(function* () {
      const { ask, first } = yield* begin((number) => (number === 1 ? Effect.never : second))
      assert.deepStrictEqual(yield* hundred(ask), Array.replicate(2, 100))
      assert.strictEqual(yield* inTime(Fiber.join(first)), 2)
    }).pipe(Effect.scoped)
  )
})

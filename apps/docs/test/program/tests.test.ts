import { assert, describe, it } from "@effect/vitest"
import { Clock, Console, Effect, Exit } from "effect"
import { TestClock } from "effect/testing"

import { consoleWith } from "../../src/program/play.ts"
import { assert as inPage, suite, TestsFailed } from "../../src/program/tests.ts"

/** Runs them all on a clock that skips ahead, and gives what they printed and how the file ended. */
const saidBy = (main: Effect.Effect<void, TestsFailed>) =>
  Effect.gen(function* () {
    const said: Array<ReadonlyArray<unknown>> = []
    const console = consoleWith(yield* Console.Console, {
      log: (...all) => said.push(all),
      error: (...all) => said.push(all)
    })
    const exit = yield* Effect.raceFirst(
      Effect.exit(Effect.provideService(main, Console.Console, console)),
      Effect.forever(TestClock.adjust("100 millis"))
    )
    return { said, exit }
  })

describe("the tests of a file that runs in the page", () => {
  it.effect("say at their own line how they went, one after the other", () =>
    Effect.gen(function* () {
      const { it: own, main } = suite()
      const order: Array<string> = []
      own.live("@line 3 waits", () =>
        Effect.andThen(
          Effect.sleep("200 millis"),
          Effect.sync(() => void order.push("waits"))
        )
      )
      own.live("@line 9 is wrong", () =>
        Effect.sync(() => {
          order.push("is wrong")
          inPage.strictEqual(1 + 1, 3)
        })
      )
      own.effect("@line 12 fails", () => Effect.die(new Error("no such node\nin a second line")))
      const { exit, said } = yield* saidBy(main)
      // The build of the site stops at a program that fails.
      assert.deepStrictEqual(exit, Exit.fail(new TestsFailed({ failed: 2, all: 3 })))
      assert.deepStrictEqual(said, [
        [{ "@line": 3 }, "\u{2713} waits 200 ms"],
        [{ "@line": 9 }, "\u{2717} is wrong: expected 2 to equal 3"],
        [{ "@line": 12 }, "\u{2717} fails: no such node"]
      ])
      assert.deepStrictEqual(order, ["waits", "is wrong"])
    })
  )

  it.effect("close what they opened before the next one starts", () =>
    Effect.gen(function* () {
      const { it: own, main } = suite()
      const order: Array<string> = []
      own.effect("opens", () =>
        Effect.acquireRelease(
          Effect.sync(() => void order.push("open")),
          () => Effect.sync(() => void order.push("closed"))
        )
      )
      own.effect("starts", () => Effect.sync(() => void order.push("next")))
      const { exit } = yield* saidBy(main)
      assert.deepStrictEqual(exit, Exit.void)
      assert.deepStrictEqual(order, ["open", "closed", "next"])
    })
  )

  it.effect("have a clock of their own that only they move, except the live ones", () =>
    Effect.gen(function* () {
      const { it: own, main } = suite()
      const seen: Array<number> = []
      const anHour = Effect.gen(function* () {
        yield* TestClock.adjust("1 hour")
        seen.push(yield* Clock.currentTimeMillis)
      })
      own.effect("one", () => anHour)
      own.effect("another", () => anHour)
      yield* main
      assert.deepStrictEqual(seen, [3_600_000, 3_600_000])
      assert.strictEqual(yield* Clock.currentTimeMillis, 0)
    })
  )

  it("say what they found instead of what they expected", () => {
    inPage.instanceOf([1], Array)
    assert.throws(() => inPage.instanceOf(1, Array), "expected 1 to be an instance of Array")
    assert.throws(() => inPage.lengthOf([1], 2), "expected 1 to equal 2")
  })

  it("compare by what is in them", () => {
    inPage.deepStrictEqual([{ a: 1 }], [{ a: 1 }])
    assert.throws(() => inPage.deepStrictEqual({ a: [1] }, { a: [2] }), 'expected {"a":[1]} to equal {"a":[2]}')
    assert.throws(() => inPage.isTrue(1), "expected 1 to equal true")
  })
})

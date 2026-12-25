import { assert, describe, it } from "@effect/vitest"
import { Console, Effect } from "effect"
import { TestClock } from "effect/testing"

import { consoleWith } from "../../src/program/play.ts"
import { assert as inPage, suite } from "../../src/program/tests.ts"

/** Runs them all on a clock that skips ahead, and gives what they printed. */
const saidBy = (main: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const said: Array<ReadonlyArray<unknown>> = []
    const console = consoleWith(yield* Console.Console, {
      log: (...all) => said.push(all),
      error: (...all) => said.push(all)
    })
    yield* Effect.raceFirst(
      Effect.provideService(main, Console.Console, console),
      Effect.forever(TestClock.adjust("100 millis"))
    )
    return said
  })

describe("the tests of a file that runs in the page", () => {
  it.effect("say at their own line how they went, one after the other", () =>
    Effect.gen(function* () {
      const { it: own, main } = suite()
      const order: Array<string> = []
      own.effect("@line 3 waits", () =>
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
      assert.deepStrictEqual(yield* saidBy(main), [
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
      yield* saidBy(main)
      assert.deepStrictEqual(order, ["open", "closed", "next"])
    })
  )

  it("compare by what is in them", () => {
    inPage.deepStrictEqual([{ a: 1 }], [{ a: 1 }])
    assert.throws(() => inPage.deepStrictEqual({ a: [1] }, { a: [2] }), 'expected {"a":[1]} to equal {"a":[2]}')
    assert.throws(() => inPage.isTrue(1), "expected 1 to equal true")
  })
})

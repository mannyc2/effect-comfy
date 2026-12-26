/** What an option may be, and what a program dies of that gives another. */
import { assert, describe, it } from "@effect/vitest"
import { Duration, Effect } from "effect"
import { ComfyConnection } from "../../src/index.ts"
import * as CheckOption from "../../src/internal/checkOption.ts"
import { defectOf } from "../defects.ts"

const refused = (value: string, expected: string) =>
  new ComfyConnection.InvalidOption({ option: "wait", value, expected })

describe("an option that is a wait", () => {
  it.effect("is read as the duration it names", () =>
    Effect.map(CheckOption.positiveDuration("wait", "2 seconds"), (wait) =>
      assert.deepStrictEqual(wait, Duration.seconds(2))
    )
  )

  it.effect.each<readonly [wait: Duration.Input, value: string]>([
    [0, "0"],
    [-1, "-1"],
    [Number.NaN, "NaN"],
    [Number.POSITIVE_INFINITY, "Infinity"],
    ["0 seconds", '"0 seconds"']
  ])("cannot be %s", ([wait, value]) =>
    Effect.gen(function* () {
      const longer = "a finite duration longer than zero"
      assert.deepStrictEqual(yield* defectOf(CheckOption.positiveDuration("wait", wait)), refused(value, longer))
      assert.deepStrictEqual(
        yield* defectOf(CheckOption.positiveDuration("wait", wait, ", or false")),
        refused(value, `${longer}, or false`)
      )
    })
  )
})

describe("an option that is a count", () => {
  it.effect("is any whole number from 1", () =>
    Effect.map(CheckOption.positiveInteger("wait", 1), (count) => assert.strictEqual(count, 1))
  )

  it.effect.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("cannot be %s", (count) =>
    Effect.map(defectOf(CheckOption.positiveInteger("wait", count)), (defect) =>
      assert.deepStrictEqual(defect, refused(`${count}`, "a positive integer"))
    )
  )
})

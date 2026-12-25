import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { worked } from "../../src/estimate/arithmetic.ts"

const known = { a: 5, b: 24, c: 1280 }

describe("a sum in a workflow", () => {
  it.each([
    ["a * b + 1", 121],
    ["1 + a * b", 121],
    ["(a + 1) * 2", 12],
    ["10 - 3 - 2", 5],
    ["c / 2 / 2", 320],
    ["floor(a / 2) * 2", 4],
    ["max(a, b, 7)", 24],
    ["ceil((a*b - 1) / 8) * 8 + 1", 121],
    ["-a + 7", 2],
    ["-2 ** 2", -4],
    ["2 ** 3 ** 1", 8],
    ["7 // 2 % 2", 1],
    ["round(a * 0.3)", 2],
    [" .5 * a ", 2.5]
  ])("%s is %d", (expression, value) => {
    assert.deepStrictEqual(worked(expression, known), Option.some(value))
  })

  it.each(["a if b > 3 else c", "d + 1", "a +", "(a", "a b", "", "a / 0", "floor", "__import__(a)", "toString(a)"])(
    "%s has more in it, or isn't one",
    (expression) => {
      assert.deepStrictEqual(worked(expression, known), Option.none())
    }
  )
})

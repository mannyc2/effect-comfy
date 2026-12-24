import { assert, describe, it } from "@effect/vitest"
import { Array, Number, Option } from "effect"
import { errorsToDetect, makeRandom, signFlip } from "../../../src/eval/internal/statistics.ts"

const tested = (differences: ReadonlyArray<number>) => Option.getOrThrow(signFlip(differences))
const intervalOf = (differences: ReadonlyArray<number>) => Option.getOrThrow(tested(differences).interval)

// Normal numbers from uniform ones, two by two (Box and Muller).
const makeNormal = (seed: number) => {
  const whole = makeRandom(seed)
  const random = () => whole() / 2 ** 32
  return () => Math.sqrt(-2 * Math.log(Math.max(1e-12, random()))) * Math.cos(2 * Math.PI * random())
}

// About a second each alone, and several beside the rest of the suite.
const simulation = { timeout: 60_000 }

// How often the test finds a difference between arms that have none.
const foundByChance = (cases: number, tries: number) => {
  const normal = makeNormal(11)
  return Array.countBy(Array.range(1, tries), () => tested(Array.makeBy(cases, () => normal())).pValue <= 0.05) / tries
}

// How often an interval that is given holds the true difference.
const covered = (cases: number, truth: number, draw: () => number) => {
  const intervals = Array.getSomes(
    Array.makeBy(1000, () => Option.flatMap(signFlip(Array.makeBy(cases, () => draw())), ({ interval }) => interval))
  )
  return Array.countBy(intervals, ({ high, low }) => low <= truth + 1e-9 && truth - 1e-9 <= high) / intervals.length
}

describe("signFlip", () => {
  it("counts the ways to flip the signs that go as far", () => {
    // Every one of 6 goes the same way: only flipping none or all goes as far, 2 of 64.
    assert.strictEqual(tested([0.1, 0.2, 0.1, 0.3, 0.2, 0.1]).pValue, 2 / 64)
    // One goes the other way by the least: that one flipped too, 4 of 64.
    assert.strictEqual(tested([0.2, 0.3, 0.4, 0.5, 0.6, -0.1]).pValue, 4 / 64)
    // Equal numbers, whose sums differ by rounding alone.
    assert.strictEqual(tested(Array.makeBy(10, () => 0.1)).pValue, 2 / 1024)
  })

  it("gives what scipy's permutation test gives", () => {
    // scipy.stats.permutation_test((d,), np.mean, permutation_type="samples", n_resamples=np.inf)
    const { pValue } = tested([0.31, -0.12, 0.25, 0.08, 0.44, -0.05, 0.19, 0.27, -0.21])
    assert.closeTo(pValue, 60 / 512, 1e-12)
  })

  it("says nothing with fewer than 6 cases that differ", () => {
    assert.isTrue(Option.isNone(signFlip([1, 1, 1, 1, 1])))
    assert.isTrue(Option.isNone(signFlip([1, 1, 1, 1, 1, 0, 0, 0])))
    assert.isTrue(Option.isSome(signFlip([1, 1, 1, 1, 1, 1, 0, 0])))
    assert.isTrue(Option.isNone(signFlip([])))
  })

  it("leaves 0 out of the interval exactly when it rejects", () => {
    const normal = makeNormal(7)
    const rejections = Array.map(Array.range(0, 299), (index) => {
      const cases = 6 + (index % 8)
      const differences = Array.makeBy(cases, () => normal() + 0.8)
      const { pValue } = tested(differences)
      const interval = intervalOf(differences)
      assert.strictEqual(pValue <= 0.05, interval.low > 0 || interval.high < 0)
      return pValue <= 0.05
    })
    assert.isTrue(Array.contains(rejections, true) && Array.contains(rejections, false))
  })

  it("has an interval whose ends the test is on the edge of rejecting", () => {
    const differences = [0.31, -0.12, 0.25, 0.08, 0.44, -0.05, 0.19, 0.27, -0.21, 0.4]
    const interval = intervalOf(differences)
    const shifted = (by: number) => tested(Array.map(differences, (difference) => difference - by)).pValue
    assert.isAbove(shifted(interval.low + 1e-6), 0.05)
    assert.isAtMost(shifted(interval.low - 1e-6), 0.05)
    assert.isAbove(shifted(interval.high - 1e-6), 0.05)
    assert.isAtMost(shifted(interval.high + 1e-6), 0.05)
  })

  it("finds a difference that is not there at most 5% of the time", simulation, () => {
    // 5% of 3000 is 150, give or take 12.
    assert.isAtMost(foundByChance(6, 3000), 0.05)
    assert.isAtMost(foundByChance(10, 3000), 0.062)
  })

  it("does so no more often when it draws the ways to flip", simulation, () => {
    // 5% of 400 is 20, give or take 4.4.
    assert.isAtMost(foundByChance(30, 400), 0.083)
  })

  it("draws ways to flip above 20 cases, the same ones each time", () => {
    const normal = makeNormal(3)
    const differences = Array.makeBy(40, () => normal() + 0.5)
    const first = tested(differences)
    assert.deepStrictEqual(tested(differences), first)
    assert.isBelow(first.pValue, 0.05)
    assert.isAbove(intervalOf(differences).low, 0)
  })

  it("has no interval for cases that all differ by one amount, whose own would be that amount alone", () => {
    const { detectable, interval, pValue } = tested(Array.makeBy(8, () => 1))
    assert.strictEqual(pValue, 2 / 256)
    assert.isTrue(Option.isNone(interval) && Option.isNone(detectable))
    // Equal but for the order they were added up in.
    assert.isTrue(
      Option.isNone(Option.getOrThrow(signFlip([0.3, 0.1 + 0.2, 0.3, 0.3, 0.3, 0.1 + 0.2], 1e-12)).interval)
    )
  })

  it(
    "has an interval that holds the true difference 9 times in 10 or more, for yes or no and for others",
    simulation,
    () => {
      const whole = makeRandom(17)
      const normal = makeNormal(19)
      // An answer that goes from no to yes in 9 cases of 10. With the intervals of one amount, 8 cases gave 0.55.
      const better = () => (whole() / 2 ** 32 < 0.9 ? 1 : 0)
      assert.isAtLeast(
        covered(8, 0.9, () => better()),
        0.95
      )
      assert.isAtLeast(
        covered(12, 0.9, () => better()),
        0.95
      )
      assert.isAtLeast(
        covered(8, 0.5, () => normal() + 0.5),
        0.93
      )
      assert.isAtLeast(
        covered(12, 0.5, () => normal() + 0.5),
        0.93
      )
    }
  )

  it("agrees with a t interval when there are many cases", () => {
    const normal = makeNormal(5)
    const differences = Array.makeBy(60, () => normal())
    const interval = intervalOf(differences)
    const mean = Number.sumAll(differences) / 60
    const error = Math.sqrt(Number.sumAll(Array.map(differences, (d) => (d - mean) ** 2)) / 59 / 60)
    // scipy.stats.t.ppf(0.975, 59)
    assert.closeTo(interval.low, mean - 2.000995378088267 * error, 0.1 * error)
    assert.closeTo(interval.high, mean + 2.000995378088267 * error, 0.1 * error)
  })
})

describe("errorsToDetect", () => {
  it("is the difference found 4 times in 5", simulation, () => {
    const normal = makeNormal(13)
    const found = (cases: number, tries: number) => {
      const shift = errorsToDetect(cases) / Math.sqrt(cases)
      const rejected = Array.countBy(
        Array.range(1, tries),
        () => tested(Array.makeBy(cases, () => normal() + shift)).pValue <= 0.05
      )
      return rejected / tries
    }
    // Each is within 3 standard errors of 0.8.
    assert.closeTo(found(6, 4000), 0.8, 0.019)
    assert.closeTo(found(10, 4000), 0.8, 0.019)
    assert.closeTo(found(13, 1500), 0.8, 0.031)
  })

  it("follows the t-test's from 13 cases on", () => {
    // scipy: t.ppf(0.975, n - 1) + t.ppf(0.8, n - 1)
    assert.closeTo(errorsToDetect(13), 3.051, 0.001)
    assert.closeTo(errorsToDetect(20), 2.954, 0.001)
    assert.closeTo(errorsToDetect(100), 2.829, 0.001)
  })
})

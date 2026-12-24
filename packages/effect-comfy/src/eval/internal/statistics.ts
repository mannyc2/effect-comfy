/**
 * The paired comparison's arithmetic: a sign-flip test on one difference per
 * case, and the interval and the power that go with that test.
 */
import { Array, Number, Option } from "effect"

const ALPHA = 0.05

/** Below this many differences that are not zero, the test cannot give 0.05: 5 give 0.0625 at best. */
export const FEWEST = 6

// Up to here every way to flip the signs is tried: 2^19 of them, a flip of all being the same.
const EXACT_UP_TO = 20
const DRAWS = 9999

/** Whole numbers below 2^32 (SplitMix32), seeded, so that a comparison gives the same answer each time. */
export const makeRandom = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x9e3779b9) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b) >>> 0
    mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35) >>> 0
    return (mixed ^ (mixed >>> 16)) >>> 0
  }
}

/** The mean, or 0 of nothing. */
export const mean = (values: ReadonlyArray<number>): number =>
  Array.isReadonlyArrayNonEmpty(values) ? Number.sumAll(values) / values.length : 0

const standardError = (values: ReadonlyArray<number>): number => {
  const center = mean(values)
  const squares = Number.sumAll(Array.map(values, (value) => (value - center) ** 2))
  return Math.sqrt(squares / (values.length - 1) / values.length)
}

/**
 * Splitting the differences in two, by which signs are flipped, gives two
 * means. The test asks how often a flipped sum is at least as far from 0 as
 * the real one. Taking a shift `t` from every difference first, that is so
 * exactly when `t` lies between the two means. So each split is a range of
 * shifts it does not speak against: `lows` and `highs`, whose first entries
 * are the split that flips nothing, which speaks against none.
 */
interface Splits {
  readonly lows: Float64Array
  readonly highs: Float64Array
}

const allSplits = (differences: ReadonlyArray<number>, total: number): Splits => {
  // The first difference is never flipped: flipping the others instead is the same split.
  const [, ...others] = differences
  const count = 2 ** others.length
  const sums = new Float64Array(count)
  const sizes = new Uint8Array(count)
  const lows = new Float64Array(count).fill(-Infinity)
  const highs = new Float64Array(count).fill(Infinity)
  Array.forEach(others, (difference, index) => {
    // The splits that flip this one and any of those before it.
    const start = 2 ** index
    for (let rest = 0; rest < start; rest++) {
      const split = start + rest
      const sum = (sums.at(rest) ?? 0) + difference
      const size = (sizes.at(rest) ?? 0) + 1
      sums[split] = sum
      sizes[split] = size
      const flipped = sum / size
      const kept = (total - sum) / (differences.length - size)
      lows[split] = Math.min(flipped, kept)
      highs[split] = Math.max(flipped, kept)
    }
  })
  return { lows, highs }
}

const someSplits = (differences: ReadonlyArray<number>, total: number): Splits => {
  const random = makeRandom(differences.length)
  const lows = new Float64Array(DRAWS + 1).fill(-Infinity)
  const highs = new Float64Array(DRAWS + 1).fill(Infinity)
  for (let draw = 1; draw <= DRAWS; draw++) {
    let sum = 0
    let size = 0
    let coins = 0
    for (let index = 0; index < differences.length; index++) {
      // Each number is 32 tosses of a coin.
      coins = index % 32 === 0 ? random() : coins >>> 1
      if ((coins & 1) === 1) {
        sum += differences.at(index) ?? 0
        size += 1
      }
    }
    if (size > 0 && size < differences.length) {
      const flipped = sum / size
      const kept = (total - sum) / (differences.length - size)
      lows[draw] = Math.min(flipped, kept)
      highs[draw] = Math.max(flipped, kept)
    }
  }
  return { lows, highs }
}

/**
 * The standard errors a difference must measure for an 80% chance of being
 * found, by the number of cases. The usual figure is 2.8, for many cases.
 * Simulated for this test up to 12 (150,000 draws or more up to 10, then
 * 40,000 or more; within 0.01), where its steps are coarse. From 13 on it is
 * within that of a t-test's.
 */
const simulated: ReadonlyArray<number> = [4.39, 3.53, 3.36, 3.27, 3.18, 3.11, 3.09]

// A quantile of Student's t from the normal one, by its Cornish-Fisher expansion.
const studentQuantile = (z: number, freedom: number): number =>
  z +
  (z ** 3 + z) / (4 * freedom) +
  (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * freedom ** 2) +
  (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * freedom ** 3)

const Z_975 = 1.959963984540054
const Z_80 = 0.8416212335729143

/** The standard errors a difference must measure to be found 80% of the time, among `cases` cases. */
export const errorsToDetect = (cases: number): number =>
  Option.getOrElse(
    Array.get(simulated, cases - FEWEST),
    () => studentQuantile(Z_975, cases - 1) + studentQuantile(Z_80, cases - 1)
  )

/** What the test says of the differences. */
export interface Tested {
  /** The chance of a mean difference this far from 0, had each case been as likely to go either way. */
  readonly pValue: number
  /**
   * Every difference the test would not reject at 0.05. It takes a case to be as likely to differ by more than
   * the mean as by less. `None` when every case differs by the same amount: the interval would be that amount
   * alone, as if no other case could differ by anything else.
   */
  readonly interval: Option.Option<{ readonly low: number; readonly high: number }>
  /** The smallest difference it had an 80% chance of finding. `None` when `interval` is. */
  readonly detectable: Option.Option<number>
}

/**
 * The two-sided sign-flip test at 0.05, on one difference per case: exact up
 * to 20 cases, by 9,999 draws above. `None` when fewer than `FEWEST` of them
 * are not zero, since it could then never reject. `rounding` is how far two
 * differences may be apart that would be equal but for how they were added up.
 */
export const signFlip = (differences: ReadonlyArray<number>, rounding = 0): Option.Option<Tested> => {
  const largest = Array.reduce(differences, 0, (most, difference) => Math.max(most, Math.abs(difference)))
  // Sums of the same numbers in another order differ by rounding.
  const tolerance = Math.max(rounding, largest * 1e-12)
  if (Array.countBy(differences, (difference) => Math.abs(difference) > tolerance) < FEWEST) {
    return Option.none()
  }
  const total = Number.sumAll(differences)
  const { lows, highs } =
    differences.length <= EXACT_UP_TO ? allSplits(differences, total) : someSplits(differences, total)
  let around = 0
  for (let split = 0; split < lows.length; split++) {
    if ((lows.at(split) ?? 0) <= tolerance && (highs.at(split) ?? 0) >= -tolerance) {
      around += 1
    }
  }
  // Every range holds the mean, so an end of the interval is where too few of them are left.
  const allowed = Math.floor(ALPHA * lows.length)
  lows.sort()
  highs.sort()
  const settle = (end: number | undefined) => (end === undefined || Math.abs(end) <= tolerance ? 0 : end)
  const [first = 0] = differences
  const varied = Array.some(differences, (difference) => Math.abs(difference - first) > tolerance)
  return Option.some({
    pValue: around / lows.length,
    interval: varied
      ? Option.some({ low: settle(lows.at(allowed)), high: settle(highs.at(-1 - allowed)) })
      : Option.none(),
    detectable: varied ? Option.some(errorsToDetect(differences.length) * standardError(differences)) : Option.none()
  })
}

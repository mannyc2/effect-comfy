/** Seconds in words. */
import { Array, Option, String } from "effect"

const whole = (value: number, one: string, many: string): string => (value === 1 ? one : `${value} ${many}`)

const apart = "\u{a0}"

/** To two digits, as close as an estimate means anything. */
const rounded = (value: number): number => {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, value))) - 1)
  return Math.round(value / unit) * unit
}

/** In a sentence: `8 seconds`, `a minute`, `4 minutes`. */
export const spoken = (seconds: number): string => {
  if (seconds < 0.95) {
    return "less than a second"
  }
  if (seconds < 10 && Math.abs(seconds - Math.round(seconds)) > 0.14) {
    return `${Math.round(seconds * 10) / 10} seconds`
  }
  if (seconds < 55) {
    return whole(Math.round(seconds), "a second", "seconds")
  }
  if (seconds < 100) {
    return seconds < 75 ? "a minute" : "a minute and a half"
  }
  return seconds < 3300
    ? whole(rounded(seconds / 60), "a minute", "minutes")
    : whole(Math.round(seconds / 3600), "an hour", "hours")
}

const said: ReadonlyArray<number> = [1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50]

const units: Array.NonEmptyReadonlyArray<readonly [seconds: number, many: string, short: string]> = [
  [3600, "hours", "h"],
  [60, "minutes", "min"],
  [1, "seconds", "s"]
]

/** The nearest number that one would say for a guess, and its unit. */
const about = (seconds: number) => {
  const unit = Option.getOrElse(
    // 55 seconds are nearer to a minute than to 50 seconds.
    Array.findFirst(units, ([each]) => seconds >= each * 0.91),
    () => units[2]
  )
  const value = seconds / unit[0]
  const count =
    value > 55
      ? rounded(value)
      : Array.reduce(said, 1, (best: number, each) =>
          Math.abs(Math.log(each / value)) < Math.abs(Math.log(best / value)) ? each : best
        )
  return { count, unit }
}

const between = (low: number, high: number, look: "spoken" | "short"): string => {
  const [from, to] = [about(low), about(high)]
  const nameOf = ({ count, unit: [, many, brief] }: typeof from): string =>
    look === "short" ? `${apart}${brief}` : ` ${count === 1 ? String.slice(many, 0, -1) : many}`
  return from.unit === to.unit && from.count === to.count
    ? `about ${from.count}${nameOf(from)}`
    : from.unit === to.unit
      ? `${from.count} to ${to.count}${nameOf(to)}`
      : `${from.count}${nameOf(from)} to ${to.count}${nameOf(to)}`
}

/** Between two times, in a sentence: `6 to 20 seconds`, `40 seconds to 2 minutes`. */
export const spokenRange = (low: number, high: number): string =>
  high < 0.95 ? "less than a second" : between(low, high, "spoken")

/** Beside a picture: `6 to 20 s`. */
export const shortRange = (low: number, high: number): string => between(low, high, "short")

/** Beside a picture: `8 s`, `4 min`. The number and its unit stay on one line. */
export const short = (seconds: number): string =>
  seconds < 9.5
    ? `${Math.max(0.1, Math.round(seconds * 10) / 10)}${apart}s`
    : seconds < 59.5 || (seconds > 60.5 && seconds < 100)
      ? `${Math.round(seconds)}${apart}s`
      : seconds < 5700
        ? `${rounded(seconds / 60)}${apart}min`
        : `${Math.round(seconds / 3600)}${apart}h`

/** The marks of a ruler from less than a second to hours. */
export const marks: ReadonlyArray<number> = [
  0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 18000, 36000
]

/** How long someone may want to wait, in seconds. */
export const waits: ReadonlyArray<number> = [2, 5, 10, 20, 30, 60, 120, 300, 600, 3600]

/** The wait to write for a place on the ruler, so that dragging gives numbers one would say. */
export const near = (seconds: number): number => {
  const unit = Option.getOrElse(
    Array.findFirst(
      [
        [10, 0.5],
        [30, 1],
        [60, 5],
        [300, 10],
        [600, 30],
        [3600, 60]
      ] as const,
      ([below]) => seconds < below
    ),
    () => [Number.POSITIVE_INFINITY, 600] as const
  )[1]
  return Math.max(unit, Math.round(seconds / unit) * unit)
}

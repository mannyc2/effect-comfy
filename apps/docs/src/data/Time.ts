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

/** A run, or as much of it as someone waited for. */
interface Lasts {
  readonly seconds: number
  /** Nobody waited for its end. */
  readonly isCut: boolean
}

/** How long a run takes, in a sentence: `4 minutes`, or `more than 4 minutes`. */
export const lasting = ({ isCut, seconds }: Lasts): string => `${isCut ? "more than " : ""}${spoken(seconds)}`

/** Beside a picture: `8 s`, `4 min`. The number and its unit stay on one line. */
export const short = (seconds: number): string =>
  seconds < 9.5
    ? `${Math.max(0.1, Math.round(seconds * 10) / 10)}${apart}s`
    : seconds < 59.5 || (seconds > 60.5 && seconds < 100)
      ? `${Math.round(seconds)}${apart}s`
      : seconds < 5700
        ? `${rounded(seconds / 60)}${apart}min`
        : `${Math.round(seconds / 3600)}${apart}h`

/** How long a run takes, beside a picture: `4 min`, or `over 4 min`. */
export const lastingShort = ({ isCut, seconds }: Lasts): string => `${isCut ? "over " : ""}${short(seconds)}`

const inMinutes = (seconds: number): string => {
  const all = Math.round(seconds)
  return `${Math.floor(all / 60)}:${String.padStart(`${all % 60}`, 2, "0")}`
}

/** On the clock of a player: `3.4 / 12.0 s`, or `0:42 / 5:10` for one of a minute or more. */
export const clock = (at: number, lasts: number): readonly [at: string, lasts: string] => {
  if (lasts < 59.5) {
    const digits = lasts < 20 ? 1 : 0
    return [at.toFixed(digits), `${lasts.toFixed(digits)}${apart}s`]
  }
  return [inMinutes(at), inMinutes(lasts)]
}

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

/** How long a run takes, and whose number that is, as a page says it. */
import { shortRange, short, spoken, spokenRange } from "../data/Time.ts"
import type { Fit } from "../estimate/fit.ts"

export const counted = (count: number, one: string, many: string): string => (count === 1 ? one : `${count} ${many}`)

/** `6 to 20 seconds`, or `8.1 seconds` for a workflow that has run here. */
export const timeOf = ({ high, low, seconds, source }: Fit): string =>
  source === "itself" ? spoken(seconds) : spokenRange(low, high)

/** The same, beside a picture. */
export const briefly = ({ high, low, seconds, source }: Fit): string =>
  source === "itself" ? short(seconds) : shortRange(low, high)

/** `6 to 20 seconds, our guess`, after `On an RTX 4070 it takes`. */
export const saidOf = (fit: Fit): string =>
  fit.source === "guess"
    ? `${timeOf(fit)}, our guess`
    : fit.source === "itself"
      ? timeOf(fit)
      : `${timeOf(fit)}, going by ${counted(fit.runs, "one run", "runs")}${fit.source === "family" ? " of this model" : ""}`

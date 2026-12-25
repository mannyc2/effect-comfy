import { Number, Option, Predicate } from "effect"
import type { Setting, Value } from "../data/Doc.ts"

/** How many digits it has after the point. A small one is written as `2.5e-7`. */
const digitsOf = (step: number): number => {
  const [, digits = "", power = "0"] = /^[^.e]*(?:\.(\d+))?(?:e(.+))?$/.exec(`${step}`) ?? []
  return Math.max(0, digits.length - globalThis.Number(power))
}

/** A number some steps up or down, as far as its class allows. What is no number has no steps. */
export const stepped = (value: Value, by: number, setting: Setting | undefined): Option.Option<number> => {
  const { max = Infinity, min = -Infinity, step = 1 } = setting ?? {}
  return Predicate.isNumber(value)
    ? Option.some(
        Math.min(max, Math.max(min, Number.round(value + by * step, Math.max(digitsOf(step), digitsOf(value)))))
      )
    : Option.none()
}

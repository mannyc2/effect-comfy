import { Number, Option, Predicate, String } from "effect"
import type { Setting, Value } from "../data/Doc.ts"

const digitsOf = (step: number): number => {
  const [, digits = ""] = String.split(`${step}`, ".")
  return digits.length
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

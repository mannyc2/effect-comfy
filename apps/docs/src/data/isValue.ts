import { Predicate } from "effect"

/** Whether an input holds one of the values that a page can show and change. */
export const isValue = (value: unknown): value is string | number | boolean =>
  Predicate.isString(value) ||
  Predicate.isBoolean(value) ||
  (Predicate.isNumber(value) && globalThis.Number.isFinite(value))

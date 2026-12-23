/** JSON with one spelling per value, so that equal values hash the same. */
import { Array, Formatter, Order, Predicate, Record } from "effect"

const byKey = Order.mapInput(Order.String, ([key]: readonly [key: string, value: unknown]) => key)

const sorted = (json: unknown): unknown =>
  Array.isArray(json)
    ? Array.map(json, (item) => sorted(item))
    : Predicate.isObject(json)
      ? Record.fromEntries(
          Array.map(Array.sort(Record.toEntries(json), byKey), ([key, value]) => [key, sorted(value)] as const)
        )
      : json

/** A JSON value as text, with the keys of every object in order. */
export const canonical = (json: unknown): string => Formatter.formatJson(sorted(json))

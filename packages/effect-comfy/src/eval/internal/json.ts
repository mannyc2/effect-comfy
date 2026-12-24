/** JSON with one spelling per value, so that equal values hash the same. */
import { Array, Formatter, Order, Predicate, Record, Schema } from "effect"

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

const isJson = Schema.is(Schema.Json)

/**
 * Where `value` holds what its JSON would not say, as paths into it: `NaN`, a
 * function, bytes, or an object that keeps its value to itself, as a `Date`
 * and a `Map` do. A class whose fields say it all, such as an `Artifact`, is
 * fine, and so is `undefined` in an object, which is as good as left out.
 */
export const notJson = (value: unknown, path = ""): ReadonlyArray<string> => {
  if (Array.isArray(value)) {
    return Array.flatMap(value, (item, index) => notJson(item, `${path}[${index}]`))
  }
  if (Predicate.isObject(value) && !ArrayBuffer.isView(value) && !Record.isEmptyRecord(value)) {
    return Array.flatMap(Record.toEntries(value), ([key, item]) =>
      item === undefined ? [] : notJson(item, path === "" ? key : `${path}.${key}`)
    )
  }
  return isJson(value) ? [] : [path]
}

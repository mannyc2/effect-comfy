/** `Schema.Literals`, for values that may be `null` too. */
import { Array, Schema } from "effect"

export const oneOf = (values: ReadonlyArray<string | number | boolean | null>) =>
  Schema.Union(Array.map(values, (value) => (value === null ? Schema.Null : Schema.Literal(value))))

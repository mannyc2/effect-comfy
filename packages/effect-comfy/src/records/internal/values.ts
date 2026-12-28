/** What an input was given, and texts to compare it by. */
import { Option, Predicate, Schema } from "effect"

export type Json = Schema.Json

const toJson = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** A text that is the same for what is the same. */
export const textOf = (value: unknown): string => Option.getOrElse(toJson(value), () => "")

/** The same for what an input was given. Few of those are objects, and this is much faster for the rest. */
export const valueText = (value: Json | undefined): string =>
  Predicate.isString(value)
    ? `"${value}`
    : Predicate.isNumber(value) || Predicate.isBoolean(value)
      ? `${value}`
      : value === undefined
        ? ""
        : textOf(value)

export const isNumber = Schema.is(Schema.Finite)

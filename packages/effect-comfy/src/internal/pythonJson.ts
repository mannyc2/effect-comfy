/**
 * JSON as Python writes it. `json.dumps`, which ComfyUI answers, sends and saves
 * with, writes `NaN`, `Infinity` and `-Infinity` for the floats that JSON has no
 * word for, and `JSON.parse` refuses the whole text for one of them. They are read
 * as `null`, which is what `JSON.stringify` writes for them.
 */
import { Array, Effect, Schema, SchemaGetter, String } from "effect"

const floatWords = ["NaN", "Infinity", "-Infinity"]

// An escape is a part of its own, so that `\"` does not end a string.
const parts = /(\\.|"|NaN|-?Infinity)/su

const withoutFloatWords = (json: string): string => {
  const [, read] = Array.mapAccum(String.split(json, parts), false, (isInString, part) => {
    if (part === '"') {
      return [!isInString, part]
    }
    return [isInString, !isInString && Array.contains(floatWords, part) ? "null" : part]
  })
  return Array.join(read, "")
}

const parse = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

/** Any value, read from JSON as Python writes it. */
export const PythonJson = Schema.String.pipe(
  Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.transformEffect((json: string) =>
      parse(json).pipe(
        Effect.catch(() => parse(withoutFloatWords(json))),
        Effect.mapError((error) => error.issue)
      )
    ),
    encode: SchemaGetter.stringifyJson()
  })
)

/** `schema`, read from JSON as Python writes it, in place of `Schema.fromJsonString`. */
export const fromPythonJson = <S extends Schema.Top>(schema: S) => PythonJson.pipe(Schema.decodeTo(schema))

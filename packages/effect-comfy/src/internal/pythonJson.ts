/**
 * JSON as Python writes it. `json.dumps`, which ComfyUI answers, sends and saves
 * with, writes `NaN`, `Infinity` and `-Infinity` for the floats that JSON has no
 * word for, and `JSON.parse` refuses the whole text for one of them. They are read
 * as `null`, which is what `JSON.stringify` writes for them, but for the number of
 * a prompt that is to run first.
 */
import { Array, Effect, Option, Record, Schema, SchemaGetter, String } from "effect"

const floatWords: Readonly<Record<string, string>> = {
  NaN: "null",
  Infinity: "null",
  "-Infinity": "null",
  // A prompt's number comes first in a list, and its id after it.
  "[-Infinity": `[${-Number.MAX_VALUE}`
}

// An escape is a part of its own, so that `\"` does not end a string. A pattern for
// a whole string would run out of stack in one with millions of them.
const parts = /\\.|"|\[-Infinity(?=, ")|NaN|-?Infinity/gsu

const withoutFloatWords = (json: string): string => {
  const read: Array<string> = []
  let isInString = false
  let end = 0
  for (const { 0: part, index = 0 } of String.matchAll(json, parts)) {
    isInString = part === '"' ? !isInString : isInString
    const word = isInString ? Option.none() : Record.get(floatWords, part)
    if (Option.isSome(word)) {
      read.push(String.slice(json, end, index), word.value)
      end = index + part.length
    }
  }
  return Array.join(Array.append(read, String.slice(json, end)), "")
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

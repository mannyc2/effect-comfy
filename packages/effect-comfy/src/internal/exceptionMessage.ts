/**
 * What a node raised. ComfyUI adds a line break and then its tips to it, so it
 * ends in a line break whenever there are none.
 */
import { Schema, SchemaGetter, String } from "effect"

export const ExceptionMessage = Schema.String.pipe(
  Schema.decode({
    decode: SchemaGetter.transform((message) => String.trimEnd(message)),
    encode: SchemaGetter.passthrough()
  })
)

/** What a failure says: the exception's text, or its type when it has none, as for a bare `assert`. */
export const failureText = (text: string, exceptionType = ""): string => (text === "" ? exceptionType : text)

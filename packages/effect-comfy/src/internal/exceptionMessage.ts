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

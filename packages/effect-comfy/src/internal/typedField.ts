/**
 * A field read with its type when present and matching, or left out when sent
 * with another type or `null`, rather than failing the enclosing object.
 */
import { Option, Schema, SchemaGetter } from "effect"

export const typedField = <S extends Schema.Top>(schema: S) => {
  const isMatch = Schema.is(schema)
  return Schema.optional(Schema.Unknown).pipe(
    Schema.decodeTo(Schema.optional(Schema.toType(schema)), {
      decode: SchemaGetter.transformOptional((value) => Option.filter(value, (field) => isMatch(field))),
      encode: SchemaGetter.passthroughSubtype()
    })
  )
}

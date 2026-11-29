/**
 * A field ComfyUI may leave out or send as `null`, decoded as left out either
 * way, so the decoded value is `T | undefined` and never `null`.
 */
import { Option, Predicate, Schema, SchemaGetter } from "effect"

export const NullAsMissing = <S extends Schema.Top>(schema: S) =>
  Schema.optional(Schema.NullOr(schema)).pipe(
    Schema.decodeTo(Schema.optional(Schema.toType(schema)), {
      decode: SchemaGetter.transformOptional((value) =>
        Option.filter(value, (present) => Predicate.isNotNull(present))
      ),
      encode: SchemaGetter.passthroughSubtype()
    })
  )

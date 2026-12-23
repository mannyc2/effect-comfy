/**
 * ComfyUI's feature flags as it sends them: the answer to `GET /features`, and
 * to a WebSocket's own `feature_flags` message.
 */
import { Option, Schema, SchemaGetter } from "effect"

// A flag `ServerFeatures` reads with a type: one sent with a value of another
// type is left out, rather than failing every flag with it.
const flagOf = <S extends Schema.Top>(schema: S) => {
  const isFlag = Schema.is(schema)
  return Schema.optional(Schema.Unknown).pipe(
    Schema.decodeTo(Schema.optional(Schema.toType(schema)), {
      decode: SchemaGetter.transformOptional((value) => Option.filter(value, (flag) => isFlag(flag))),
      encode: SchemaGetter.passthroughSubtype()
    })
  )
}

/** What ComfyUI sends, as `ServerFeatures`. */
export const RawServerFeatures = Schema.StructWithRest(
  Schema.Struct({
    supports_preview_metadata: flagOf(Schema.Boolean),
    max_upload_size: flagOf(Schema.Finite),
    node_replacements: flagOf(Schema.Boolean)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

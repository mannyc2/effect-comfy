/**
 * ComfyUI's feature flags as it sends them: the answer to `GET /api/features`, and
 * to a WebSocket's own `feature_flags` message.
 */
import { Schema } from "effect"
import { typedField } from "./typedField.ts"

/** What ComfyUI sends, as `ServerFeatures`. */
export const RawServerFeatures = Schema.StructWithRest(
  Schema.Struct({
    supports_preview_metadata: typedField(Schema.Boolean),
    max_upload_size: typedField(Schema.Finite),
    node_replacements: typedField(Schema.Boolean),
    assets: typedField(Schema.Boolean)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

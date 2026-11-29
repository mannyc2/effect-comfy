/**
 * ComfyUI's API format: the workflow `POST /prompt` takes, which
 * Export (API) writes and a saved image's `prompt` chunk holds. Each key is
 * a node id, and each value a node: `{ class_type, inputs, _meta }`. An input
 * is either a value or a link, `[nodeId, outputSlot]`.
 *
 * @since 0.0.0
 */
import { Schema } from "effect"

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

/**
 * A workflow in ComfyUI's API format, read as a JSON object and no more.
 * Kept open on purpose: ComfyUI validates it, and `Template.make` reads its
 * nodes with `ApiNode` and reports each one that does not fit.
 *
 * @since 0.0.0
 * @category models
 */
export const ApiWorkflow = Schema.Record(Schema.String, Schema.Unknown)

/**
 * @since 0.0.0
 * @category models
 */
export type ApiWorkflow = typeof ApiWorkflow.Type

/**
 * One node of an API-format workflow. Keys besides `class_type`, `inputs` and
 * `_meta.title` are kept as they are.
 *
 * @since 0.0.0
 * @category models
 */
export const ApiNode = Schema.StructWithRest(
  Schema.Struct({
    class_type: Schema.String,
    inputs: Schema.Record(Schema.String, Schema.Unknown),
    _meta: Schema.optional(Schema.StructWithRest(Schema.Struct({ title: Schema.optional(Schema.String) }), Rest))
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type ApiNode = typeof ApiNode.Type

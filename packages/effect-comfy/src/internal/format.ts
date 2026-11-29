/**
 * Telling ComfyUI's two workflow formats apart: the editor's has a `nodes`
 * list, which no API-format workflow has (its keys are node ids).
 */
import { Schema } from "effect"

/** Whether a workflow is in the editor's format rather than the API format. */
export const isEditorFormat: (workflow: unknown) => boolean = Schema.is(
  Schema.Struct({ nodes: Schema.Array(Schema.Unknown) })
)

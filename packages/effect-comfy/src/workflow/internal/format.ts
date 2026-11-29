/**
 * Telling ComfyUI's two workflow formats apart: the editor's has a `nodes`
 * list, which no API-format workflow has (its keys are node ids).
 */
import { Schema } from "effect"

/** Whether a workflow is in the editor's format rather than the API format. */
export const isEditorFormat: (workflow: unknown) => boolean = Schema.is(
  Schema.Struct({ nodes: Schema.Array(Schema.Unknown) })
)

/** The one description both converters give a node whose class the server does not have. */
export const unknownNodeClass = (node: string, classType: string): string =>
  `Node ${node} is a ${classType}, which this server does not have. Install the custom node that provides it, or remove node ${node}.`

/** The workflow that the page makes a picture of. */
import { Schema } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { Picture } from "../../export/commands.ts"
import { About, Drawn } from "../../export/Drawing.ts"

export const Subject = Schema.Struct({
  /** What the address calls it: a workflow of this site, or one that someone opened. */
  id: Schema.String,
  title: Schema.String,
  /** The name of its file, for a command that draws it. */
  file: Schema.String,
  /** The file is a picture that the workflow made. */
  isResult: Schema.Boolean,
  /** As ComfyUI's editor saves it. */
  editor: Schema.Unknown,
  /** What it made, on the node that shows it. */
  pictures: Schema.Array(Picture),
  definitions: NodeSpec.ObjectInfo
})
export type Subject = typeof Subject.Type

/** The workflow that is there before anyone brings one, drawn when the site was built. */
export const Still = Schema.Struct({ subject: Subject, about: About, drawn: Drawn })
export type Still = typeof Still.Type

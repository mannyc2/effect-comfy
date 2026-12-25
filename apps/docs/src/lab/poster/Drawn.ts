/** The workflow that the page draws at first, as a picture to share, and the code that does it. */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Code } from "../../data/Doc.ts"

export const Subject = Schema.Struct({
  /** What the picture is called, and its file. */
  title: Schema.String,
  /** As ComfyUI's editor saves it. */
  editor: Schema.Unknown,
  /** What it made, on the node that shows it. */
  pictures: Schema.Array(Schema.Struct({ node: Schema.String, href: Schema.String }))
})
export type Subject = typeof Subject.Type

export const Drawn = Schema.Struct({ subject: Subject, scene: Scene.Schema, code: Code })
export type Drawn = typeof Drawn.Type

/** The workflow that the home page draws, and the code that does it. */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Code } from "../../data/Doc.ts"
import { Subject } from "../../tools/picture/Subject.ts"

export const Drawn = Schema.Struct({
  subject: Subject,
  /** Its first picture, which is there without anything that draws. */
  scene: Scene.Schema,
  code: Code
})
export type Drawn = typeof Drawn.Type

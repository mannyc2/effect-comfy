/** All that is set in the panel, for a page that says it in another way: as a command, or as code. */
import { Schema } from "effect"
import { Picture } from "./commands.ts"
import { About } from "./Drawing.ts"
import { Settings } from "./Settings.ts"

export const Chosen = Schema.Struct({
  settings: Settings,
  /** The pictures that nodes show. One of a node that isn't in the part that is drawn is left out. */
  pictures: Schema.Array(Picture),
  /** How many pixels a PNG has to each of the picture's. */
  sharpness: Schema.Finite,
  /** The file has the workflow in it. */
  holdsWorkflow: Schema.Boolean,
  /** What the workflow has, once it was read. */
  about: Schema.NullOr(About),
  /** What the picture shows has notes too, whether it shows them or not. */
  hasNotes: Schema.Boolean
})
export type Chosen = typeof Chosen.Type

/** As many as a PNG has when nobody says. The library and the command have the same. */
export const usualSharpness = 2

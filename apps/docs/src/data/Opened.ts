/** What the site says of a workflow that someone opened here, beside what it says of every workflow. */
import { Schema } from "effect"
import { Recipe } from "./Collection.ts"

/** A set of nodes that someone made, by the name that ComfyUI's registry has for it. */
export const Pack = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  /** The classes in the workflow that are from it. */
  classes: Schema.Array(Schema.String)
})
export type Pack = typeof Pack.Type

export const Opened = Schema.Struct({
  /** The name of its file. */
  file: Schema.String,
  /** Whether someone has that file. They don't if they pasted the text, or opened a picture of the site's own. */
  isOnDisk: Schema.Boolean,
  /** When it was opened first, in milliseconds. */
  at: Schema.Finite,
  /** It came with a picture that it made. */
  isResult: Schema.Boolean,
  /** The custom nodes that it needs. */
  packs: Schema.Array(Pack),
  /** The classes that this site doesn't know, and of which the file doesn't say where they are from. */
  strays: Schema.Array(Schema.String),
  /** The files that it reads from ComfyUI's `input` folder. */
  reads: Schema.Array(Schema.String),
  /** Whose times its own go by. */
  like: Schema.optionalKey(Schema.Struct({ id: Schema.String, title: Schema.String }))
})
export type Opened = typeof Opened.Type

/** A workflow on the shelf: enough to know it again, and to have it among the site's own. */
export const Card = Schema.Struct({
  id: Schema.String,
  file: Schema.String,
  at: Schema.Finite,
  recipe: Recipe,
  /** Its canvas, small: where each node is, with the color of its title bar, and the wires. */
  map: Schema.Struct({
    width: Schema.Finite,
    height: Schema.Finite,
    boxes: Schema.Array(
      Schema.Struct({
        x: Schema.Finite,
        y: Schema.Finite,
        width: Schema.Finite,
        height: Schema.Finite,
        color: Schema.String
      })
    ),
    wires: Schema.Array(Schema.Struct({ path: Schema.String, color: Schema.String }))
  }),
  /** A small copy of the picture that came with it, as a data address. */
  picture: Schema.optionalKey(Schema.String)
})
export type Card = typeof Card.Type

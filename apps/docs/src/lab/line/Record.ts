/** A run over the cable that is over: what was seen of it, and its record as drawn. The build makes the one that the page starts with. */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Seen } from "./Seen.ts"

export const Drawings = Schema.Struct({ wide: Scene.Schema, narrow: Scene.Schema })
export type Drawings = typeof Drawings.Type

export const Record = Schema.Struct({ seen: Schema.Array(Seen), drawings: Drawings })
export type Record = typeof Record.Type

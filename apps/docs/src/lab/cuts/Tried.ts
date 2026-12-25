/** What came of asking for a picture and losing the connection on the way. */
import { Schema } from "effect"

/** Who asks: the library, or a script of one's own with `fetch` and a `WebSocket`. */
export const Way = Schema.Literals(["library", "plain"])
export type Way = typeof Way.Type

export const Tried = Schema.Struct({
  /** When the connection went, in milliseconds of ComfyUI's time. */
  cut: Schema.Finite,
  /** Whether it gave the picture. Else it waits for good. */
  isDone: Schema.Boolean,
  /** How long the test took, in milliseconds of ours. */
  took: Schema.Finite
})
export type Tried = typeof Tried.Type

/** All runs of each kind. The build makes the ones that the page starts with. */
export const Tries = Schema.Struct({ library: Schema.Array(Tried), plain: Schema.Array(Tried) })
export type Tries = typeof Tries.Type

/** What can be seen of an agent that calls a workflow. */
import { Schema } from "effect"
import { Values } from "./wishes.ts"

export const Picture = Schema.Struct({ href: Schema.String, width: Schema.Int, height: Schema.Int })
export type Picture = typeof Picture.Type

export const Seen = Schema.TaggedUnion({
  /** The agent has read which tools there are, and calls one. */
  Called: { tool: Schema.String, sent: Values },
  /** A node of the workflow works. */
  Worked: { node: Schema.String },
  Stepped: { step: Schema.Int, of: Schema.Int },
  /** The call's answer, with the picture in it. */
  Answered: { picture: Picture },
  Failed: { text: Schema.String }
})
export type Seen = typeof Seen.Type

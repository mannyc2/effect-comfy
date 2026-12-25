/** What the other files share. It is no module of the library. */
import { Schema } from "effect"

const plain = {
  Plain: {}
} as const

/** How a note is drawn. */
export const Look = Schema.TaggedUnion({
  ...plain,
  /** With a line around it. */
  Framed: { width: Schema.Finite }
})

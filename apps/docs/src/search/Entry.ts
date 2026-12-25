/**
 * What the search finds. Each area of the site writes a file of these,
 * `data/search/<area>.json`, and one that isn't there has nothing to find.
 */
import { Schema } from "effect"

export const Entry = Schema.Struct({
  title: Schema.String,
  /** What it is a part of. */
  section: Schema.String,
  href: Schema.String,
  /** The name by which it is known inside what it is a part of. */
  own: Schema.optionalKey(Schema.String),
  /** Others that it is found by. */
  words: Schema.optionalKey(Schema.String),
  /** What it is, in a sentence. */
  says: Schema.optionalKey(Schema.String),
  /** It is a page, where others of its area are a part of one. */
  isWhole: Schema.optionalKey(Schema.Boolean)
})
export type Entry = typeof Entry.Type

export const Entries = Schema.Array(Entry)

/** The areas, in the order in which they come where they fit as well. */
export const areas = [
  { id: "pages", title: "Pages", isCode: false },
  { id: "exports", title: "Reference", isCode: true },
  { id: "errors", title: "Errors", isCode: true },
  { id: "types", title: "By type", isCode: false },
  { id: "guides", title: "Guides", isCode: false },
  { id: "commands", title: "Commands", isCode: true },
  { id: "workflows", title: "Workflows", isCode: false },
  { id: "nodes", title: "Nodes of ComfyUI", isCode: true }
] as const

export const AreaId = Schema.Literals(Array.from(areas, ({ id }) => id))
export type AreaId = typeof AreaId.Type

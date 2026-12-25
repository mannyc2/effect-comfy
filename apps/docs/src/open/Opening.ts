/** What the page asks of the worker that opens workflows. A large one takes a second or two, in which the page has to go on. */
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import { Arrangement, Doc } from "../data/Doc.ts"
import { Card } from "../data/Opened.ts"
import { Placements } from "../data/Placements.ts"
import { RecipePage } from "../data/RecipePage.ts"
import { Changes } from "../engine/changes.ts"
import { Comparison } from "../tools/compare/Comparison.ts"
import { CannotRead } from "./files.ts"

/** The worker started again since the workflow was opened, so it has to be opened again. */
export class NotOpen extends Schema.TaggedError<NotOpen, { readonly brand: unique symbol }>()("NotOpen", {
  id: Schema.String
}) {}

/** A file as someone gave it. */
export const Given = Schema.Struct({
  name: Schema.String,
  bytes: Schema.Uint8Array,
  /** When, in milliseconds. */
  at: Schema.Finite,
  /** Where a layout put everything the last time that it was open. */
  tidy: Schema.optionalKey(Placements)
})
export type Given = typeof Given.Type

const Asked = Schema.Struct({ id: Schema.String, changes: Changes, arrangement: Arrangement })

/** One of two workflows to compare: one of the site, or one that is open here. */
export const Compared = Schema.Struct({ id: Schema.String, isOpened: Schema.Boolean })
export type Compared = typeof Compared.Type

export const Opening = RpcGroup.make(
  Rpc.make("Open", { payload: Given, success: Schema.Struct({ card: Card, page: RecipePage }), error: CannotRead }),
  Rpc.make("Draw", {
    payload: Asked,
    success: Schema.Struct({
      doc: Doc,
      /** Where the layout put everything, when it had to find that out. */
      tidy: Schema.optionalKey(Placements)
    }),
    error: Schema.Union([NotOpen, CannotRead])
  }),
  Rpc.make("Write", { payload: Asked, success: Schema.Unknown, error: Schema.Union([NotOpen, CannotRead]) }),
  Rpc.make("Compare", {
    payload: Schema.Struct({ a: Compared, b: Compared }),
    success: Comparison,
    error: Schema.Union([NotOpen, CannotRead])
  })
)

/**
 * Where the drawing has the picture that a file came with, and where it has
 * room for one that a run makes. No drawing can load such an address. The page
 * puts its own in their place (`Opener.ts`).
 */
export const itsPicture = "its:picture"
export const noPicture = "no:picture"

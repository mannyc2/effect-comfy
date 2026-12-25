/** A few nodes for the way into the tools, with no more than those to load until someone looks for others. */
import { Array, Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { once } from "../../app/once.ts"
import { PageMissing, reader } from "../../data/Pages.ts"
import { listOf } from "../finder/listing.ts"
import { Entry, NodeIndex } from "../nodes/Data.ts"

/** As many as fit under the field. */
const most = 6

export class GetMatches extends Query.Service<GetMatches>()("docs/tools/GetMatches", {
  args: { find: Schema.String, have: Schema.optional(Schema.String), want: Schema.optional(Schema.String) },
  success: Schema.Struct({
    entries: Schema.Array(Entry),
    /** How many there are. */
    count: Schema.Int
  }),
  error: PageMissing,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const read = yield* reader(NodeIndex)
      const index = yield* once(read("nodes/index"))
      return ({ find, have, want }) =>
        Effect.map(index, (all) => {
          const found = listOf(all, find, { have, want })
          return { entries: Array.take(found, most), count: found.length }
        })
    })
  )
}

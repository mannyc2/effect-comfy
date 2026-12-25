/** What the search finds in one area, for a link that leads to one of those. */
import { Effect } from "effect"
import { Query } from "effect/ui"
import { PageMissing, reader } from "../data/Pages.ts"
import { AreaId, Entries } from "../search/Entry.ts"

export class GetFound extends Query.Service<GetFound>()("docs/peek/GetFound", {
  args: { area: AreaId },
  success: Entries,
  error: PageMissing,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(Entries),
      (read) =>
        ({ area }) =>
          read(`search/${area}`)
    )
  )
}

/** What two workflows differ in. The build has written some answers. The worker that opens workflows finds the others. */
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { PageMissing, reader } from "../../data/Pages.ts"
import { CannotRead } from "../../open/files.ts"
import { NotHere, Opener } from "../../open/Opener.ts"
import { Compared } from "../../open/Opening.ts"
import { Comparison } from "./Comparison.ts"
import { fileOf, isReady } from "./ready.ts"

export class GetComparison extends Query.Service<GetComparison>()("docs/tools/GetComparison", {
  args: { a: Compared, b: Compared },
  success: Comparison,
  error: Schema.Union([NotHere, CannotRead, PageMissing]),
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { compare } = yield* Opener
      const read = yield* reader(Comparison)
      return ({ a, b }) =>
        !a.isOpened && !b.isOpened && isReady(a.id, b.id) ? read(fileOf(a.id, b.id)) : compare(a, b)
    })
  )
}

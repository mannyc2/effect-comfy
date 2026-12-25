/**
 * Gets what a page shows before the page comes in. The one before it stays
 * until then, so nobody looks at an empty page, and the two can turn into each
 * other.
 */
import { Effect, Layer } from "effect"
import { Command, type Query } from "effect/ui"
import { GetCollection, GetRecipe } from "../data/queries.ts"
import { GetOpened, GetShelf } from "../open/commands.ts"
import { DocsRoute } from "../routes.ts"

type Pages = GetCollection | GetRecipe | GetOpened

const needsOf = (route: DocsRoute): Effect.Effect<void, never, Pages | Query.Cache> =>
  DocsRoute.guards.Recipe(route)
    ? Effect.ignore(GetRecipe.get({ id: route.params.id }))
    : DocsRoute.guards.Workflows(route) || DocsRoute.guards.Compare(route)
      ? Effect.ignore(GetCollection.get({}))
      : DocsRoute.guards.Yours(route) && route.search.file !== undefined
        ? Effect.ignore(GetOpened.get({ id: route.search.file }))
        : Effect.void

/** Longer than this, and the page says itself that it is loading. */
const patience = "4 seconds"

/** Done once the page can show what it is about, or can say what went wrong. */
export class Prepare extends Command.Service<Prepare>()("docs/Prepare", {
  args: { route: DocsRoute },
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<Pages>(),
      (pages) =>
        ({ route }) =>
          needsOf(route).pipe(Effect.provide(pages), Effect.timeoutOption(patience), Effect.asVoid)
    )
  )
}

export const layer = Layer.provideMerge(
  Prepare.layer,
  Layer.mergeAll(GetCollection.layer, GetRecipe.layer, GetOpened.layer, GetShelf.layer)
)

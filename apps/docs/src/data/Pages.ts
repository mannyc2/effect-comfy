/** Where a page's data comes from: files on the server, the same files over HTTP in a browser. */
import { Context, Effect, Layer, Schema } from "effect"
import { HttpClient } from "effect/http"

/** There is no such page. */
export class PageMissing extends Schema.TaggedError<PageMissing, { readonly brand: unique symbol }>()("PageMissing", {
  page: Schema.String
}) {}

export class Pages extends Context.Service<
  Pages,
  { readonly read: (name: string) => Effect.Effect<unknown, PageMissing> }
>()("docs/Pages") {}

export const PagesHttp = Layer.effect(
  Pages,
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    return Pages.of({
      read: (name) =>
        client.get(`/data/${name}.json`).pipe(
          Effect.flatMap((response) => response.json),
          Effect.mapError(() => new PageMissing({ page: name }))
        )
    })
  })
)

/** Reads a file of a page as what it holds. */
export const reader = <A, I>(schema: Schema.Codec<A, I>) =>
  Effect.map(Pages, (pages) =>
    Effect.fnUntraced(function* (name: string) {
      return yield* Effect.mapError(
        Schema.decodeUnknownEffect(schema)(yield* pages.read(name)),
        () => new PageMissing({ page: name })
      )
    })
  )

/** The status that a page is answered with. */
import { Array, Option, Record, Schema, String } from "effect"
import { DocsRoute } from "../routes.ts"

/** What a page read, by query: each with its arguments, and 1 when it failed. */
const Reads = Schema.Record(
  Schema.String,
  Schema.Array(Schema.TupleWithRest(Schema.Tuple([Schema.String, Schema.Int]), [Schema.Unknown]))
)
const readsIn = Schema.decodeUnknownOption(Reads)

/**
 * 500 for a page that isn't whole, which stops the build: a part of it failed,
 * something that it reads isn't there, or its time was over before it had its
 * heading. Without this it would be published as an empty page.
 */
export const statusOf = (
  route: DocsRoute,
  rendered: {
    readonly html: string
    readonly failures: ReadonlyArray<unknown>
    readonly state: { readonly "~query"?: unknown }
  }
): number => {
  const reads = Option.getOrElse(readsIn(rendered.state["~query"] ?? {}), () => ({}))
  const isWhole =
    rendered.failures.length === 0 &&
    String.includes(rendered.html, "<h1") &&
    !Array.some(Array.flatten(Record.values(reads)), ([, failed]) => failed === 1)
  return !isWhole ? 500 : DocsRoute.guards.NotFound(route) ? 404 : 200
}

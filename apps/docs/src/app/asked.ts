/** What a page asks of the browser, which can lack it, or refuse. */
import { Effect, Schema } from "effect"

export class BrowserRefused extends Schema.TaggedError<BrowserRefused, { readonly brand: unique symbol }>()(
  "BrowserRefused",
  { cause: Schema.Defect() }
) {}

export const asked = <A>(ask: () => PromiseLike<A>): Effect.Effect<A, BrowserRefused> =>
  Effect.tryPromise({ try: ask, catch: (cause) => new BrowserRefused({ cause }) })

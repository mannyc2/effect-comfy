/** Loads code that a page needs only once someone uses it. */
import { Effect, Schema } from "effect"

/** The code didn't come: the connection is gone, or the site has a new version, which no longer has this file. */
export class DidNotLoad extends Schema.TaggedError<DidNotLoad, { readonly brand: unique symbol }>()("DidNotLoad", {
  cause: Schema.Defect()
}) {
  override get message(): string {
    return "This part of the page did not load. Load the page again."
  }
}

/** Use it for every `import()` in an effect: with `Effect.promise`, a file that is gone would take the component with it. */
export const chunk = <A>(load: () => Promise<A>): Effect.Effect<A, DidNotLoad> =>
  Effect.tryPromise({ try: load, catch: (cause) => new DidNotLoad({ cause }) })

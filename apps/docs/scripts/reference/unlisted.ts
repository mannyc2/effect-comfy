/** Stops the build when the library has something new that a page would leave out without a word. */
import { Array, Effect, Schema } from "effect"

export class Unlisted extends Schema.TaggedError<Unlisted, { readonly brand: unique symbol }>()("Unlisted", {
  names: Schema.Array(Schema.String),
  /** The list that they belong in, and the file it is in. */
  list: Schema.String
}) {
  override get message(): string {
    return `The reference would leave out ${Array.join(this.names, ", ")}. Add what is missing to ${this.list}.`
  }
}

/** Fails with those that a list doesn't have, if there are any. */
export const wantNone = (names: ReadonlyArray<string>, list: string): Effect.Effect<void, Unlisted> =>
  Array.isReadonlyArrayEmpty(names) ? Effect.void : Effect.fail(new Unlisted({ names, list }))

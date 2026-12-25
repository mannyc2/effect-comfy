/** A tool takes a workflow of the site and one that someone opened by the same name in its address. */
import { Effect, Option, Predicate, String } from "effect"
import type { CannotRead } from "../open/files.ts"
import type { NotHere } from "../open/Opener.ts"

type Finding<A> = (id: string) => Effect.Effect<A, NotHere | CannotRead>

/** An opened file has the start of its hash at the end of its name, so it is looked for on the shelf first. */
export const opensFirst = <A>(id: string, opened: Finding<A>, ours: Finding<A>): Effect.Effect<A, NotHere | CannotRead> => {
  const [first, then] = Option.isSome(String.match(id, /-[0-9a-f]{6}$/)) ? [opened, ours] : [ours, opened]
  return Effect.catchTag(first(id), "NotHere", () => then(id))
}

const notHere = "This browser doesn’t have that workflow. Open its file again."

/** For someone who came by an address of a file that is on another computer, or that can't be read any more. */
export const whyNot = (error: Option.Option<NotHere | CannotRead>): string =>
  Option.match(error, {
    onNone: () => notHere,
    onSome: (each) => (Predicate.isTagged(each, "CannotRead") ? each.reason : notHere)
  })

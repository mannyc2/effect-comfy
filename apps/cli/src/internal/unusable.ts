/**
 * What a command was given and cannot use, said in one line.
 */
import { Array, Effect, Option, PlatformError, Predicate, Schema, String } from "effect"
import { CliError } from "effect/cli"

// What a workflow from someone else could move the cursor with, hide text with,
// or turn it around with. Joiners and variation selectors stay: emoji have them.
const unsafe = /([\p{Cc}\p{Bidi_Control}\u{2028}\u{2029}])/u

const codeOf = (character: string): number => Option.getOrElse(String.charCodeAt(character, 0), () => 0)

/** A text as it is safe to print on one line of a terminal: with control characters as `\u` escapes. */
export const safe = (text: string): string =>
  Array.join(
    // Every second part is a character that the pattern matched.
    Array.map(String.split(text, unsafe), (part, index) =>
      index % 2 === 0 ? part : `\\u${String.padStart(String.toUpperCase(codeOf(part).toString(16)), 4, "0")}`
    ),
    ""
  )

/** The same for a text of several lines. */
export const safeLines = (text: string): string =>
  Array.join(
    Array.map(String.split(text, "\n"), (line) => safe(line)),
    "\n"
  )

/** Something the command was given cannot be read or written, or is not what it was given as. */
export class Unusable extends Schema.TaggedError<Unusable, { readonly brand: unique symbol }>()("Unusable", {
  given: Schema.String,
  reason: Schema.String
}) {
  override get message(): string {
    return `${safe(this.given)}: ${safeLines(this.reason)}`
  }

  override get [CliError.userMessage](): string {
    return `comfy: ${this.message}`
  }
}

// What keeps a file from being read or written most often, in words.
const troubles: ReadonlyArray<readonly [tag: string, says: string]> = [
  ["NotFound", "There is no such file"],
  ["PermissionDenied", "Permission denied"],
  ["BadResource", "This is not a file"]
]

const reasonOf = (error: { readonly message: string }): string =>
  Option.match(
    Array.findFirst(troubles, ([tag]) => PlatformError.isPlatformError(error) && Predicate.isTagged(error.reason, tag)),
    { onNone: () => error.message, onSome: ([, says]) => says }
  )

/** Says in one line which file could not be read or written, for a command that has no words of its own for it. */
export const unusableFile = (error: PlatformError.PlatformError): Unusable =>
  new Unusable({
    given: `${(Predicate.isTagged(error.reason, "BadArgument") ? undefined : error.reason.pathOrDescriptor) ?? error.reason.module}`,
    reason: reasonOf(error)
  })

/** Says what a failure is about: the file, or whatever else was given. */
export const about =
  (given: string) =>
  <A, E extends { readonly message: string }, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, Unusable, R> =>
    Effect.mapError(self, (error) => new Unusable({ given, reason: reasonOf(error) }))

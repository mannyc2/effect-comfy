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

const isNotFolder = Schema.is(Schema.Struct({ code: Schema.Literal("ENOTDIR") }))

// What the system says of any other, such as a full disk, is in the cause.
const reasonOf = (error: { readonly message: string }): string => {
  if (!PlatformError.isPlatformError(error)) {
    return error.message
  }
  const { reason } = error
  // What Effect itself refuses, such as a user without a home folder, it says in words.
  if (reason.description !== undefined) {
    return reason.description
  }
  // A `BadResource` too, but the file is not the one that was given.
  if (isNotFolder(reason.cause)) {
    return "A part of this path is a file, not a folder"
  }
  return Option.match(
    Array.findFirst(troubles, ([tag]) => Predicate.isTagged(reason, tag)),
    {
      onNone: () => (Predicate.isError(reason.cause) ? reason.cause.message : error.message),
      onSome: ([, says]) => says
    }
  )
}

/** Says what a failure is about: the file, or whatever else was given. */
export const about =
  (given: string) =>
  <A, E extends { readonly message: string }, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, Unusable, R> =>
    Effect.mapError(self, (error) => new Unusable({ given, reason: reasonOf(error) }))

/** The same for `file`, of work that can also fail for what is no file's matter: that error stays as it is. */
export const aboutFile =
  (file: string) =>
  <A, E, R>(self: Effect.Effect<A, E | PlatformError.PlatformError, R>): Effect.Effect<A, E | Unusable, R> =>
    Effect.mapError(self, (error) =>
      PlatformError.isPlatformError(error) ? new Unusable({ given: file, reason: reasonOf(error) }) : error
    )

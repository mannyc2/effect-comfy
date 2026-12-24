/**
 * Characters that take no room on screen, as Unicode lists them
 * (`Default_Ignorable_Code_Point`): zero-width spaces and joiners, every
 * direction mark, embedding, override and isolate (U+061C, U+200E, U+202A to
 * U+202E, U+2066 to U+2069 and the rest of `Bidi_Control`), fillers that pass
 * for a blank name (U+3164, U+115F), the soft hyphen, variation selectors, tag
 * characters and U+FEFF. Typed raw into source, one cannot be seen in an
 * editor or a review, so a string or a name holds more than it shows.
 *
 * The code generator escapes these, and the repo's `no-invisible-characters`
 * lint rule (`scripts/lint/rules/no-invisible-characters.ts`) reports these, so
 * a module the generator writes passes the rule.
 */
import { Array, Option, String } from "effect"

/** One invisible character. Global, for `String.matchAll` and `String.replaceAll`. */
export const invisible = /\p{Default_Ignorable_Code_Point}/gu

/** Whether `text` holds an invisible character. */
export const hasInvisible = (text: string): boolean => Option.isSome(String.search(text, invisible))

/** Each UTF-16 unit of `text` as a `\u` escape. */
export const unitEscapes = (text: string): string =>
  Array.join(
    Array.map(
      Array.getSomes(Array.makeBy(text.length, (i) => String.charCodeAt(text, i))),
      (unit) => `\\u${String.padStart(String.toUpperCase(unit.toString(16)), 4, "0")}`
    ),
    ""
  )

/**
 * JSON with all that `pattern` matches written as escapes, which keep its
 * value, for where it goes cannot hold those characters. The pattern has one
 * group, around the whole of it.
 */
export const escapeMatches = (json: string, pattern: RegExp): string =>
  Array.join(
    // Every second part is one that the pattern matched.
    Array.map(String.split(json, pattern), (part, index) => (index % 2 === 0 ? part : unitEscapes(part))),
    ""
  )

/**
 * `text` with each invisible character written as the `\u` escapes of its
 * UTF-16 units, as JSON writes an escape: `\u200B`, or `\uDB40\uDC41` for
 * U+E0041. In a JSON or JavaScript string the escapes keep its value; in a
 * comment, which reads no escapes, they show where the character was.
 */
export const escapeInvisible = (text: string): string =>
  // Almost no text holds one (3 of the 17,294 texts of ComfyUI 0.46.4's node
  // classes), so one search spares the rest a test per character.
  hasInvisible(text)
    ? Array.join(
        Array.map(Array.fromIterable(text), (character) =>
          hasInvisible(character) ? unitEscapes(character) : character
        ),
        ""
      )
    : text

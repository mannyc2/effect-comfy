/**
 * Write a character that takes no room on screen (a zero-width or
 * direction-changing character, a filler, a variation selector) as its `\u`
 * escape. Typed raw, it cannot be seen in an editor or a review, so a regex, a
 * string or a name holds more than it shows.
 *
 * The rule reports the characters the library's code generator escapes
 * (`invisible`, Unicode's `Default_Ignorable_Code_Point`), so a module it
 * writes passes. An emoji built with U+FE0F or a zero-width joiner is written
 * with escapes too.
 */
import { Array, Effect, Option, Predicate, String } from "effect"
import { Diagnostic, type ESTree, type Range, Rule, RuleContext, Visitor } from "effect-oxlint"
import { invisible } from "../../../packages/effect-comfy/src/internal/invisible.ts"

/**
 * The invisible characters core `no-irregular-whitespace` already reports in
 * code and comments, which `no-invisible-characters` reports only inside a
 * string, a template or a regex, where the core rule does not look.
 */
const irregularWhitespace = /^[\u180E\u200B\uFEFF]$/u

/** A character's code point in hex, `200C` or `E0001`. */
const codePoint = (character: string): string =>
  String.padStart(String.toUpperCase(Option.getOrElse(String.codePointAt(character, 0), () => 0).toString(16)), 4, "0")

/** The escape that writes a code point: `\u200C`, or `\u{E0001}` above U+FFFF. */
const unicodeEscape = (hex: string): string => (String.length(hex) > 4 ? `\\u{${hex}}` : `\\u${hex}`)

// Where the core rule does not look: strings, template text and regexes.
const literalRange = (node: ESTree.Node): Option.Option<Range> =>
  node.type === "TemplateElement" || (node.type === "Literal" && (Predicate.isString(node.value) || "regex" in node))
    ? Option.some(node.range)
    : Option.none()

export const noInvisibleCharacters = Rule.define({
  name: "no-invisible-characters",
  meta: Rule.meta({ type: "problem", description: "Write invisible characters as \\u escapes, never raw." }),
  create: function* () {
    const context = yield* RuleContext
    // A file's byte order mark is not in the text: oxlint takes it off first.
    const found = Array.fromIterable(String.matchAll(context.sourceCode.text, invisible))
    if (Array.isReadonlyArrayEmpty(found)) {
      return Visitor.merge()
    }

    const report = (character: string, start: number) => {
      const hex = codePoint(character)
      return context.report(
        Diagnostic.make({
          node: { range: [start, start + character.length] },
          message: `Write the invisible character U+${hex} as ${unicodeEscape(hex)}: typed raw, it cannot be seen.`
        })
      )
    }

    return yield* Visitor.accumulate(
      "Literal, TemplateElement",
      (node) => literalRange(node),
      (literals) =>
        Effect.forEach(
          found,
          ({ 0: character, index = 0 }) =>
            irregularWhitespace.test(character) &&
            !Array.some(literals, ([start, end]) => start <= index && index < end)
              ? Effect.void
              : report(character, index),
          { discard: true }
        )
    )
  }
})

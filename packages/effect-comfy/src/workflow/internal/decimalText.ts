/**
 * Reads a number from decimal text, as `NodeSpec.fromText` does for `Int` and
 * `Float` inputs, and says why other text does not read as one.
 *
 * `Schema.FiniteFromString` reads text with `Number()`, which also takes
 * `0x10`, `0b11`, `0o7`, padded text such as ` 12 ` and the empty string, so
 * the text must first match a decimal pattern: an optional sign, digits with
 * an optional fraction (`7`, `7.5`, `.5`, `5.`) and an optional exponent
 * (`1e-4`). `FiniteFromString` then refuses what reads as no finite number:
 * `1e999` (the pattern already refuses `Infinity` and `NaN`).
 */
import { Schema } from "effect"

const DecimalText = Schema.String.check(
  Schema.isPattern(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u, { expected: "a decimal number" })
)

/**
 * The number that `text` reads as, or why it reads as none: "Expected a
 * decimal number" or "Expected a finite number".
 */
export const decode = Schema.decodeUnknownResult(DecimalText.pipe(Schema.decodeTo(Schema.FiniteFromString)))

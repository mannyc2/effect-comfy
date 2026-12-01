/**
 * Reads a number from decimal text, as `NodeSpec.fromText` does for `Int` and
 * `Float` inputs, and says why other text does not read as one.
 *
 * `Schema.FiniteFromString` reads text with `Number()`, which also takes
 * `0x10`, `0b11`, `0o7`, `5.`, padded text such as ` 12 ` and the empty
 * string, so the text must first pass `Schema.isStringFinite`: an optional
 * sign, digits with an optional fraction (`7`, `7.5`, `.5`) and an optional
 * exponent (`1e-4`). It is the check `RpcCli` reads a number flag with
 * (through `Schema.toCodecStringTree`), so `comfy run --set steps=5.` and a
 * derived command given `--steps 5.` both refuse `5.`. `FiniteFromString`
 * then refuses what reads as no finite number: `1e999`.
 */
import { Schema } from "effect"

const DecimalText = Schema.String.check(Schema.isStringFinite({ expected: "a decimal number" }))

/**
 * The number that `text` reads as, or why it reads as none: "Expected a
 * decimal number" or "Expected a finite number".
 */
export const decode = Schema.decodeUnknownResult(DecimalText.pipe(Schema.decodeTo(Schema.FiniteFromString)))

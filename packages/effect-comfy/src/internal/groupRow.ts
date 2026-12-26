/**
 * The dotted names a DynamicGroup's rows give a node's inputs:
 * `<group>.<row>.<field>`, such as `loras.0.strength`.
 */
import { Option, Schema, String } from "effect"

// A row number as ComfyUI reads one: ASCII digits, without a leading zero.
const decodeRow = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)).pipe(
    Schema.decodeTo(Schema.FiniteFromString.check(Schema.isInt()))
  )
)

/** The row of `group` that `name` is in, and what it is called there, if it is in one. */
export const read = (group: string, name: string): Option.Option<{ readonly row: number; readonly field: string }> => {
  if (!String.startsWith(name, `${group}.`)) {
    return Option.none()
  }
  const rest = String.slice(name, group.length + 1)
  return Option.gen(function* () {
    const dot = yield* String.indexOf(rest, ".")
    const row = yield* decodeRow(String.slice(rest, 0, dot))
    const field = yield* Option.liftPredicate(String.slice(rest, dot + 1), (text) => String.isNonEmpty(text))
    return { row, field }
  })
}

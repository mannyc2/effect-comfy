/** What the editor makes of a value that a node saved as text, for a widget of another kind. */
import { Option, Predicate, Record, Result, String } from "effect"
import * as NodeSpec from "../NodeSpec.ts"
import * as DecimalText from "./decimalText.ts"

const switches: Readonly<Record<string, boolean>> = { true: true, false: false }

// A whole number that is too large to be exact stays a text, which ComfyUI reads as it is written.
const numberIn = (text: string): Option.Option<number> =>
  Option.filter(
    Result.getSuccess(DecimalText.decode(text)),
    (value) => !Number.isInteger(value) || Number.isSafeInteger(value)
  )

const valueIn = (text: string, spec: NodeSpec.InputSpec): Option.Option<unknown> =>
  NodeSpec.InputSpec.guards.Boolean(spec)
    ? Record.get(switches, String.toLowerCase(text))
    : NodeSpec.InputSpec.isAnyOf(["Int", "Float"])(spec)
      ? numberIn(text)
      : Option.none()

/**
 * The value that the widget of an input starts at for the one that was saved:
 * `false` for the text `"false"` in a switch, which ComfyUI would take for true,
 * and `20` for `"20"` in a number. Any other value is as it was saved
 * (`restoredWidgetValue.ts`, ComfyUI_frontend 1.61.13).
 */
export const restoredValue = ({ spec }: NodeSpec.InputSlot, saved: unknown): unknown =>
  Predicate.isString(saved) ? Option.getOrElse(valueIn(String.trim(saved), spec), () => saved) : saved

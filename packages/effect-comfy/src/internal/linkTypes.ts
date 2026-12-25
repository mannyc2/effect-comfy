/**
 * Whether an output's type fits an input's: for checking a workflow
 * (`validation.ts`), and for what to link to a node
 * (`workflow/internal/nodeRanking.ts`).
 */
import { Array, String } from "effect"

const typesIn = (type: string): ReadonlyArray<string> => Array.map(String.split(type, ","), (part) => String.trim(part))

/** Whether a type stands for any: `*`, a MatchType, or a list that holds `*`. */
export const isAnyType = (type: string): boolean =>
  type === "*" || type === "COMFY_MATCHTYPE_V3" || Array.contains(typesIn(type), "*")

/**
 * Whether a link of `received` fits an input of `expected`, as ComfyUI's
 * `validate_node_input` decides (`comfy_execution/validation.py`, not strict):
 * the same type, either one `*` or a MatchType, or, read as comma-separated
 * lists of types, either one holding `*` or the two sharing a type.
 */
export const typesMatch = (received: string, expected: string): boolean => {
  if (received === expected || isAnyType(received) || isAnyType(expected)) {
    return true
  }
  const taken = typesIn(expected)
  return Array.some(typesIn(received), (type) => Array.contains(taken, type))
}

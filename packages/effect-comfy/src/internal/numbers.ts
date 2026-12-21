/**
 * The checks a number input's value passes, as ComfyUI makes them when it
 * validates a prompt, for `NodeSpec.valueSchema` and `Graph.toSchema`.
 */
import { Predicate, Schema } from "effect"

/**
 * Any whole number, as ComfyUI's `int()` takes it. `Schema.Int` stops at
 * 2^53, and a seed goes up to 2^64 - 1: the editor sends one past 2^53 as the
 * nearest number JavaScript holds.
 */
export const Integer = Schema.Finite.check(
  Schema.makeFilter((n: number) => globalThis.Number.isInteger(n), {
    expected: "an integer",
    toJsonSchema: () => ({ type: "integer" }),
    arbitraryConstraint: { number: "integer" }
  })
)

/** `schema` with an input's `min` and `max`, each when it has one. */
export const bounded = (
  schema: Schema.Codec<number>,
  bounds: { readonly min?: number | undefined; readonly max?: number | undefined }
): Schema.Codec<number> => {
  const min = Predicate.isUndefined(bounds.min) ? schema : schema.check(Schema.isGreaterThanOrEqualTo(bounds.min))
  return Predicate.isUndefined(bounds.max) ? min : min.check(Schema.isLessThanOrEqualTo(bounds.max))
}

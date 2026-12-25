/** What the workflows of the collection with one model are set to, to hold another beside. */
import { Array, Number, Option, Order, Schema } from "effect"
import type { Recipe, Settings } from "../data/Collection.ts"

const Range = Schema.Struct({ least: Schema.Finite, usual: Schema.Finite, most: Schema.Finite })
type Range = typeof Range.Type

export const Norms = Schema.Struct({
  family: Schema.String,
  /** How many workflows these are from. */
  count: Schema.Int,
  steps: Schema.optionalKey(Range),
  guidance: Schema.optionalKey(Range)
})
export type Norms = typeof Norms.Type

/** Fewer say nothing of what is usual. */
const enough = 3

const rangeOf = (
  recipes: ReadonlyArray<Recipe>,
  of: (settings: Settings) => number | undefined
): Option.Option<Range> => {
  const values = Array.sort(
    Array.getSomes(Array.map(recipes, ({ settings }) => Option.fromUndefinedOr(of(settings)))),
    Order.Number
  )
  return values.length < enough
    ? Option.none()
    : Option.map(Array.get(values, Math.floor(values.length / 2)), (usual) => ({
        least: Number.min(...([values[0] ?? usual, usual] as const)),
        usual,
        most: values[values.length - 1] ?? usual
      }))
}

export const normsOf = (recipes: ReadonlyArray<Recipe>, family: string | undefined): Option.Option<Norms> => {
  const same = Array.filter(recipes, (each) => family !== undefined && each.family === family)
  const [steps, guidance] = [
    rangeOf(same, (settings) => settings.steps),
    rangeOf(same, (settings) => settings.guidance)
  ]
  return family === undefined || (Option.isNone(steps) && Option.isNone(guidance))
    ? Option.none()
    : Option.some({
        family,
        count: same.length,
        ...(Option.isSome(steps) && { steps: steps.value }),
        ...(Option.isSome(guidance) && { guidance: guidance.value })
      })
}

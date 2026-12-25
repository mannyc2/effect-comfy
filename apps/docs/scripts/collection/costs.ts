/**
 * What a run of each recipe costs, and how often people prefer what it makes.
 *
 * The cost is a guess from its files and its settings (`src/estimate/cost.ts`).
 * **The preference is made up**, mostly from how new a recipe is.
 */
import { Array, DateTime, Number, Option, String } from "effect"
import type { Cost, Recipe } from "../../src/data/Collection.ts"
import type { ModelFile } from "../../src/data/RecipePage.ts"
import { costOf } from "../../src/estimate/cost.ts"
import type { Api } from "../../src/estimate/settings.ts"

/** A number from 0 to 1 that is always the same for the same text. */
const chance = (text: string): number => {
  let hash = 2_166_136_261
  for (const letter of text) {
    hash = Math.imul(hash ^ Option.getOrElse(String.codePointAt(letter, 0), () => 0), 16_777_619)
  }
  return ((hash >>> 0) % 10_000) / 10_000
}

const day = (date: string): number =>
  Option.match(DateTime.make(date), { onNone: () => 0, onSome: (at) => DateTime.toEpochMillis(at) / 86_400_000 })

const round = (value: number, digits: number): number => Number.round(value, digits)

interface Known extends Pick<Recipe, "id" | "title" | "task" | "date"> {
  readonly family: string | undefined
  readonly workflow: Api
  readonly models: ReadonlyArray<ModelFile>
}

/** A cost for each recipe, with the preferences spread over the recipes of each task. */
export const costsOf = (recipes: ReadonlyArray<Known>): ReadonlyArray<Cost> => {
  const days = Array.map(recipes, ({ date }) => day(date))
  const [first, last] = [Math.min(...days), Math.max(...days)]
  const liked = Array.map(recipes, ({ date, id, title }) => {
    const recent = (day(date) - first) / (last - first || 1)
    const quick = /turbo|schnell|distill|lightning|fast|flash/i.test(title) ? 0.09 : 0
    const small = /int8|fp8/i.test(title) ? 0.02 : 0
    // The smaller file of a recipe gives nearly the picture that the larger one does.
    const same = String.replace(id, /-int8$/, "")
    return recent * 0.62 + chance(same) * 0.38 - quick - small
  })
  return Array.map(recipes, (recipe, index) => {
    const own = liked[index] ?? 0
    const others = Array.filter(recipes, ({ id, task }) => task === recipe.task && id !== recipe.id)
    const beaten = Array.filter(others, (other) => (liked[recipes.indexOf(other)] ?? 0) < own)
    const rank = others.length === 0 ? 0.5 : beaten.length / others.length
    return costOf({
      ...recipe,
      // Nobody wins or loses all of their comparisons.
      preferred: round(0.14 + rank * 0.72 + (chance(`${recipe.id} liked`) - 0.5) * 0.07, 3)
    })
  })
}

/**
 * What a run of each recipe costs, and how often people prefer what it makes.
 *
 * **None of this is measured.** It is worked out from the size of the models,
 * the steps and the pixels, and the preference mostly from how new a recipe is,
 * so that the pages have numbers of the right size to be designed with. A
 * benchmark replaces this file.
 */
import { Array, DateTime, Number, Option, String } from "effect"
import type { Cost, Recipe } from "../../src/data/Collection.ts"
import { decodingOf, loadOf, roomOf, workOf } from "../../src/estimate/cost.ts"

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

type Known = Pick<Recipe, "id" | "title" | "task" | "date" | "bytes" | "settings">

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
    const load = loadOf(recipe.task, recipe.settings)
    const gigabytes = Math.max(0.4, recipe.bytes / 1e9)
    // The rest are text encoders and the like, which run once.
    const model = Math.min(gigabytes * 0.6, 30)
    const own = liked[index] ?? 0
    const others = Array.filter(recipes, ({ id, task }) => task === recipe.task && id !== recipe.id)
    const beaten = Array.filter(others, (other) => (liked[recipes.indexOf(other)] ?? 0) < own)
    const rank = others.length === 0 ? 0.5 : beaten.length / others.length
    return {
      load: round(gigabytes / 2.6, 1),
      once: round(0.5 + gigabytes * 0.02 + decodingOf(load), 2),
      step: round(0.024 * model * workOf(load), 3),
      steps: load.steps,
      memory: round(1.4 + model * 1.05 + roomOf(load), 1),
      // Nobody wins or loses all of their comparisons.
      preferred: round(0.14 + rank * 0.72 + (chance(`${recipe.id} liked`) - 0.5) * 0.07, 3)
    }
  })
}

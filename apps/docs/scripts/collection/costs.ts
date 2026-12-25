/**
 * What a run of each recipe costs.
 *
 * **None of this is measured.** It is worked out from the size of the models,
 * the steps and the pixels, so that the pages have numbers of the right size to
 * be designed with. A benchmark replaces this file.
 */
import { Array, Number } from "effect"
import type { Cost, Recipe } from "../../src/data/Collection.ts"
import { decodingOf, loadOf, roomOf, workOf } from "../../src/estimate/cost.ts"

const round = (value: number, digits: number): number => Number.round(value, digits)

type Known = Pick<Recipe, "task" | "bytes" | "settings">

export const costsOf = (recipes: ReadonlyArray<Known>): ReadonlyArray<Cost> =>
  Array.map(recipes, ({ bytes, settings, task }) => {
    const load = loadOf(task, settings)
    const gigabytes = Math.max(0.4, bytes / 1e9)
    // The rest are text encoders and the like, which run once.
    const model = Math.min(gigabytes * 0.6, 30)
    return {
      load: round(gigabytes / 2.6, 1),
      once: round(0.5 + gigabytes * 0.02 + decodingOf(load), 2),
      step: round(0.024 * model * workOf(load), 3),
      steps: load.steps,
      memory: round(1.4 + model * 1.05 + roomOf(load), 1)
    }
  })

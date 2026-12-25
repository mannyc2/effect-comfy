/** Of what people make most, the workflow with its code here that they open most often. */
import { Array, Option, Order } from "effect"
import type { Recipe, Task } from "../../src/data/Collection.ts"
import type { Kinds } from "../../src/data/Kinds.ts"

/** From what most people want to what few know that ComfyUI does. */
const shown: ReadonlyArray<Task> = ["image", "edit", "animate", "sound", "shape", "enlarge"]

const byOpened = Order.mapInput(Order.Number, ({ opened }: Recipe) => opened)

export const kindsOf = (recipes: ReadonlyArray<Recipe>): Kinds => ({
  all: recipes.length,
  kinds: Array.getSomes(
    Array.map(shown, (task) => {
      const alike = Array.filter(recipes, (recipe) => recipe.task === task)
      const coded = Array.filter(alike, ({ coded: isCoded }) => isCoded)
      return Option.map(
        Array.isArrayNonEmpty(coded) ? Option.some(Array.max(coded, byOpened)) : Option.none(),
        ({ family, id, picture, title }) => ({ task, others: alike.length - 1, id, name: family ?? title, picture })
      )
    })
  )
})

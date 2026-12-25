/** Which two workflows the page compares, and which others it offers in place of each. */
import { Array, Option, Record } from "effect"
import type { Recipe } from "../../data/Collection.ts"
import type { Card } from "../../data/Opened.ts"
import { nameOf } from "../../data/Tasks.ts"
import type { PickOption } from "../../ui/Pick.ts"
import { ready } from "./ready.ts"

/** A workflow that can be compared: one of the site, or one that someone opened. */
export interface Found {
  readonly id: string
  readonly recipe: Recipe
  readonly card?: Card
}

export interface Known {
  readonly recipes: ReadonlyArray<Recipe>
  readonly cards: ReadonlyArray<Card>
}

export const find = ({ cards, recipes }: Known, id: string): Option.Option<Found> =>
  Option.orElse(
    Option.map(
      Array.findFirst(recipes, (recipe) => recipe.id === id && recipe.coded),
      (recipe): Found => ({ id, recipe })
    ),
    () =>
      Option.map(
        Array.findFirst(cards, (card) => card.id === id),
        (card): Found => ({ id, recipe: card.recipe, card })
      )
  )

/** The workflows of the site that are most like one, the closest first. */
export const closeTo = ({ recipes }: Known, { recipe }: Found): ReadonlyArray<Recipe> => {
  const known = Record.fromEntries(Array.map(recipes, (each) => [each.id, each] as const))
  const kin = Array.filter(
    Array.getSomes(Array.map(recipe.kin, (id) => Record.get(known, id))),
    ({ coded }) => coded
  )
  // What else is built around the same model, for the same thing.
  const others = Array.filter(
    recipes,
    ({ coded, family, id, task }) => coded && id !== recipe.id && task === recipe.task && family !== undefined && family === recipe.family
  )
  return Array.dedupeWith([...kin, ...others], (one, other) => one.id === other.id)
}

/** The ids of the two. Whoever says only one of them gets the closest one to it. */
export const pairFor = (
  known: Known,
  { a, b }: { readonly a?: string | undefined; readonly b?: string | undefined }
): { readonly a: string; readonly b: string } => {
  const [first] = ready
  if (a !== undefined && b !== undefined) {
    return { a, b }
  }
  const own = a ?? b
  if (own === undefined) {
    return first
  }
  // One of the pairs that are worth a look, else its closest relative.
  const other = Option.getOrElse(
    Option.orElse(
      Option.map(
        Array.findFirst(ready, (pair) => pair.a === own || pair.b === own),
        (pair) => (pair.a === own ? pair.b : pair.a)
      ),
      () =>
        Option.flatMap(find(known, own), (found) =>
          Option.map(Array.head(closeTo(known, found)), ({ id }) => id)
        )
    ),
    () => (own === first.a ? first.b : first.a)
  )
  return a === undefined ? { a: other, b: own } : { a: own, b: other }
}

/** What can be in one place of the two: yours, those close to the other one, and then all others. */
export const optionsFor = (known: Known, other: Option.Option<Found>): ReadonlyArray<PickOption> => {
  const close = Option.match(other, { onNone: () => [], onSome: (found) => closeTo(known, found) })
  const isClose = new Set(Array.map(close, ({ id }) => id))
  return [
    ...Array.map(known.cards, ({ id, recipe }) => ({ value: id, label: recipe.title, note: "Yours" })),
    ...Array.map(close, ({ id, title }) => ({ value: id, label: title, note: "Close to the other" })),
    ...Array.map(
      Array.filter(known.recipes, ({ coded, id }) => coded && !isClose.has(id)),
      ({ id, task, title }) => ({ value: id, label: title, note: nameOf(task) })
    )
  ]
}

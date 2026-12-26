/** The workflows that are most like one, each with what turns the one into the other. */
import { Array, Option, Order, pipe, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Difference, Recipe } from "../data/Collection.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import { lasting } from "../data/Time.ts"
import { does, listed, spokenPart } from "../describe/summary.ts"
import { DocsRoute } from "../routes.ts"
import { gigabytes } from "../workbench/Facts.ts"
import { Shot } from "../workflows/Shot.ts"

type Near = RecipePage["near"][number]

const valueOf = (differences: ReadonlyArray<Difference>, setting: string) =>
  Option.flatMap(
    Array.findFirst(differences, (each) => each.setting === setting),
    ({ to }) => Option.fromUndefinedOr(to)
  )

/** What is different about one with the same parts. It is nothing where this page doesn't know what it is. */
const elseOf = ({ differences, recipe }: Pick<Near, "differences" | "recipe">, than: Recipe): string | undefined => {
  if (recipe.task !== than.task) {
    return `${does[recipe.task]}.`
  }
  const isSame = differences.length === 0
  // The size of some files is not known.
  if (recipe.bytes === 0 || than.bytes === 0) {
    return undefined
  }
  const [size, other] = [gigabytes(recipe.bytes / 1e9), gigabytes(than.bytes / 1e9)]
  return size === other
    ? isSame
      ? "The same parts and settings."
      : undefined
    : `${isSame ? "The same parts and settings, with" : "With"} ${size} of model files instead of ${other}.`
}

/** What is different about it, the most telling first, in a sentence. */
export const differenceOf = (
  { adds, differences, drops, recipe }: Pick<Near, "adds" | "differences" | "drops" | "recipe">,
  than: Recipe
): string | undefined => {
  const model = Option.map(valueOf(differences, "model"), (name) => `${name} instead`)
  const settings = Array.getSomes([
    Option.map(valueOf(differences, "steps"), (steps) => (steps === 1 ? "one step" : `${steps} steps`)),
    Option.map(
      Option.all([valueOf(differences, "width"), valueOf(differences, "height")]),
      ([width, height]) => `${width} \u{d7} ${height}`
    ),
    Option.map(valueOf(differences, "guidance"), (guidance) => `a guidance of ${guidance}`),
    Option.map(valueOf(differences, "sampler"), (name) => `the ${name} sampler`)
  ])
  const parts = [...Array.map(adds, (part) => spokenPart(part)), ...Array.map(drops, (part) => `no ${part}`)]
  const words = Array.take([...Option.toArray(model), ...parts, ...settings], 3)
  return words.length === 0 ? elseOf({ differences, recipe }, than) : `${String.capitalize(listed(words))}.`
}

const timeOf = (recipe: Recipe, than: Recipe, gpu: Gpu): string => {
  const [mine, other] = [fitOf(than.cost, gpu), fitOf(recipe.cost, gpu)]
  if (!other.fits) {
    return `Too large for ${gpu.called}`
  }
  if (other.isCut) {
    return String.capitalize(lasting(other))
  }
  const share = other.seconds / mine.seconds
  return share > 0.93 && share < 1.07
    ? "As fast"
    : `${String.capitalize(lasting(other))}, ${
        share < 1
          ? share < 0.67
            ? `${Math.round((1 / share) * 10) / 10} times as fast`
            : "a little faster"
          : share > 1.5
            ? `${Math.round(share * 10) / 10} times as long`
            : "a little longer"
      }`
}

export const Relatives = <M>(
  h: Html.H<M>,
  { gpu, near, recipe }: { readonly near: RecipePage["near"]; readonly recipe: Recipe; readonly gpu: Gpu }
) => {
  const close = pipe(
    near,
    Array.sortWith(({ likeness }) => -likeness, Order.Number),
    Array.take(5)
  )
  return (
    close.length > 0 &&
    h.section
      .class("relatives")
      .attr("aria-labelledby", "relatives")
      .children(
        h.h2.attr("id", "relatives").children("Close to it"),
        h.ul.children(
          Array.map(close, (each) =>
            h.li.key(each.id).children(
              h.a
                .class("relative")
                .attr("href", DocsRoute.Recipe.href({ params: { id: each.id } }))
                .children(
                  Shot(h, each.recipe, { sizes: "112px" }),
                  h.span.children(h.strong(each.recipe.title), h.span.children(differenceOf(each, recipe))),
                  h.span.class("relative-time").children(timeOf(each.recipe, recipe, gpu))
                )
            )
          )
        )
      )
  )
}

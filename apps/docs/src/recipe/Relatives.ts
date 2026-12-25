/** The workflows that are most like one, each with what turns the one into the other. */
import { Array, Option, Order, pipe, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Difference, Recipe } from "../data/Collection.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import { spoken } from "../data/Time.ts"
import { listed, spokenPart } from "../describe/summary.ts"
import { DocsRoute } from "../routes.ts"
import { Shot } from "../workflows/Shot.ts"

type Near = RecipePage["near"][number]

const valueOf = (differences: ReadonlyArray<Difference>, setting: string) =>
  Option.flatMap(
    Array.findFirst(differences, (each) => each.setting === setting),
    ({ to }) => Option.fromUndefinedOr(to)
  )

/** What is different about it, the most telling first, in a sentence. */
const differenceOf = ({ adds, differences, drops }: Near): string => {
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
  const parts = [
    ...Array.map(adds, (part) => spokenPart(part)),
    ...Array.map(drops, (part) => `no ${part}`)
  ]
  const words = Array.take([...Option.toArray(model), ...parts, ...settings], 3)
  return words.length === 0 ? "The same parts and settings, from another file." : `${String.capitalize(listed(words))}.`
}

const timeOf = (recipe: Recipe, than: Recipe, gpu: Gpu): string => {
  const [mine, other] = [fitOf(than.cost, gpu), fitOf(recipe.cost, gpu)]
  if (other.how === "no") {
    return `Too large for ${gpu.called}`
  }
  const share = other.seconds / mine.seconds
  return share > 0.93 && share < 1.07
    ? "As fast"
    : `${String.capitalize(spoken(other.seconds))}, ${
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
                  h.span.children(h.strong(each.recipe.title), h.span.children(differenceOf(each))),
                  h.span.class("relative-time").children(timeOf(each.recipe, recipe, gpu))
                )
            )
          )
        )
      )
  )
}

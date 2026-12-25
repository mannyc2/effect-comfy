/** The other modules: one to go to from the list beside a page, and the ones before and after at its end. */
import { Array, Option, String } from "effect"
import type { Html } from "effect/ui/html"
import { DocsRoute } from "../routes.ts"
import { Choice } from "../ui/Choice.ts"
import { Icon } from "../ui/Icon.ts"
import type { Around, ModulePage } from "./Data.ts"

interface Place {
  readonly entry: string
  readonly module: string
}

const places = (around: Around) =>
  Array.flatMap(around, ({ from, id, modules }) => Array.map(modules, (module) => ({ entry: id, module, from })))

const hrefOf = ({ entry, module }: Place) => DocsRoute.Module.href({ params: { entry, module } })

/** The route of what `ModuleChoice` picked. */
export const routeOf = (picked: string): DocsRoute => {
  const [entry, module = ""] = String.split(picked, "/")
  return DocsRoute.Module({ params: { entry, module } })
}

/** The way back to the whole reference, over what a page has beside it. */
export const BackToAll = <M>(h: Html.H<M>) =>
  h.a.class("module-back").attr("href", DocsRoute.Reference.href()).children(Icon(h, "back"), "Reference")

export const ModuleChoice = <M>(
  h: Html.H<M>,
  { onPick, page }: { readonly page: ModulePage; readonly onPick: (picked: string) => M }
) =>
  h.div.class("module-choice").children(
    BackToAll(h),
    Choice(h, {
      key: "module",
      props: {
        name: "Module",
        look: "field",
        value: `${page.entry}/${page.name}`,
        options: Array.map(places(page.around), ({ entry, from, module }) => ({
          value: `${entry}/${module}`,
          label: module,
          note: from
        }))
      },
      onEmit: { Picked: ({ value }) => onPick(value) }
    })
  )

export const Neighbors = <M>(h: Html.H<M>, page: ModulePage) => {
  const all = places(page.around)
  const here = Array.findFirstIndex(all, ({ entry, module }) => entry === page.entry && module === page.name)
  const next = (by: number) => Option.flatMap(here, (at) => Array.get(all, at + by))
  const sides = [
    { side: "before", place: next(-1) },
    { side: "after", place: next(1) }
  ]
  return h.nav
    .class("neighbors")
    .attr("aria-label", "Other modules")
    .children(
      Array.flatMap(sides, ({ place, side }) =>
        Option.toArray(
          Option.map(place, (each) =>
            h.a
              .key(side)
              .class(`neighbor-${side}`)
              .attrs({ href: hrefOf(each), rel: side === "before" ? "prev" : "next" })
              .children(h.strong(each.module), h.span(each.from))
          )
        )
      )
    )
}

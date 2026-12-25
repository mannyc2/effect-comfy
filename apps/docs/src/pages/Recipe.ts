/** A workflow taken apart: what it costs on your card, its code and graph with values to change, a run of it, and what is like it. */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { GetRecipe } from "../data/queries.ts"
import { Lead } from "../recipe/Lead.ts"
import { Relatives } from "../recipe/Relatives.ts"
import { DocsRoute } from "../routes.ts"
import { Findings } from "../workbench/Findings.ts"
import { makeWorkbench } from "../workbench/Workbench.ts"

export const RecipeView = makeWorkbench({
  name: "RecipeView",
  lead: (h, bench) => Lead(h, bench),
  after: (h, bench) => {
    const { gpu, page } = bench
    return h.div.children(Findings(h, bench), Relatives(h, { near: page.near, recipe: page.recipe, gpu }))
  }
})

export const RecipeNoDeps = Html.component({
  name: "Recipe",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { page: { query: GetRecipe, args: ({ props }) => ({ id: props.id }) } }
}).make({
  init: () => null,
  update: ($) => $.model,
  head: ({ queries }) =>
    AsyncResult.isSuccess(queries.page)
      ? [
          Head.title(queries.page.value.recipe.title),
          HtmlHead.meta({ name: "description", content: queries.page.value.recipe.summary })
        ]
      : [],
  view: (h) =>
    AsyncResult.match(h.queries.page, {
      onInitial: () => h.div.class("page"),
      onFailure: () =>
        h.div
          .class("page")
          .children(
            h.h1("There is no such workflow"),
            h.p.children(h.a.attr("href", DocsRoute.Workflows.href()).children("See all of them"))
          ),
      onSuccess: ({ value }) => RecipeView(h, { key: value.recipe.id, props: value })
    })
})

export const Recipe = RecipeNoDeps.pipe(Component.provide(GetRecipe.layer))

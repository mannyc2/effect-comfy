/** One guide. */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { GetGuide, GetGuides } from "../../data/queries.ts"
import { untilRead } from "../../reference/waiting.ts"
import { DocsRoute } from "../../routes.ts"
import { alternate } from "../../ui/AsText.ts"
import { GuideView } from "../GuideView.ts"

export const GuideNoDeps = Html.component({
  name: "Guide",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    guide: { query: GetGuide, args: ({ props }) => ({ id: props.id }) },
    guides: { query: GetGuides, args: () => ({}) }
  }
}).make({
  init: () => null,
  update: ($) => $.model,
  // One for both: a page may not say twice that it waits.
  subscriptions: ({ queries }) => [untilRead(AsyncResult.all({ guide: queries.guide, guides: queries.guides }))],
  head: ({ queries }) =>
    AsyncResult.isSuccess(queries.guide)
      ? [
          Head.title(queries.guide.value.title),
          HtmlHead.meta({ name: "description", content: queries.guide.value.summary }),
          alternate(DocsRoute.Guide.href({ params: { id: queries.guide.value.id } }))
        ]
      : [],
  view: (h) =>
    AsyncResult.match(AsyncResult.all({ guide: h.queries.guide, guides: h.queries.guides }), {
      onInitial: () => h.div.class("page"),
      onFailure: () =>
        h.div
          .class("page")
          .children(
            h.h1("There is no such guide"),
            h.p.children(h.a.attr("href", DocsRoute.Guides.href()).children("See all of them"))
          ),
      onSuccess: ({ value }) => GuideView(h, { key: value.guide.id, props: value })
    })
})

export const Guide = GuideNoDeps.pipe(Component.provide([GetGuide.layer, GetGuides.layer]))

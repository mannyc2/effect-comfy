/** The page of a module of the library. */
import { Array, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { DocsRoute } from "../../routes.ts"
import type { Sentence } from "../Data.ts"
import { ModuleView } from "../ModuleView.ts"
import { alternate } from "../../ui/AsText.ts"
import { GetModule } from "../queries.ts"
import { untilRead } from "../waiting.ts"

const textOf = (sentence: Sentence) =>
  Array.join(
    Array.map(sentence, ({ text }) => text),
    ""
  )

export const ModuleNoDeps = Html.component({
  name: "Module",
  props: Schema.Struct({ entry: Schema.String, module: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { page: { query: GetModule, args: ({ props }) => ({ entry: props.entry, module: props.module }) } }
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: ({ queries }) => [untilRead(queries.page)],
  head: ({ props, queries }) =>
    Option.match(AsyncResult.value(queries.page), {
      onNone: () => [Head.title(props.module)],
      onSome: ({ from, name, says }) => [
        Head.title(`${name} from ${from}`),
        HtmlHead.meta({ name: "description", content: textOf(says) }),
        alternate(DocsRoute.Module.href({ params: props }))
      ]
    }),
  view: (h) =>
    AsyncResult.match(h.queries.page, {
      onInitial: () => h.div.class("page"),
      onFailure: () =>
        h.div
          .class("page")
          .children(
            h.h1("There is no such module"),
            h.p.children(h.a.attr("href", DocsRoute.Reference.href()).children("See all of them"))
          ),
      onSuccess: ({ value }) => ModuleView(h, { key: value.name, props: { page: value } })
    })
})

export const Module = ModuleNoDeps.pipe(Component.provide(GetModule.layer))

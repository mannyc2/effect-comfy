/** Every way a call can fail, by what went wrong, each with what it carries, what can give it and how to answer it. */
import { Array, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { DocsRoute } from "../../routes.ts"
import { Sample } from "../../ui/Sample.ts"
import { BackToAll } from "../Around.ts"
import type { ErrorsData } from "../Data.ts"
import { EntryView } from "../EntryView.ts"
import { LongPage } from "../LongPage.ts"
import { alternate } from "../../ui/AsText.ts"
import { PageTitle } from "../PageTitle.ts"
import { GetErrors } from "../queries.ts"
import { untilRead } from "../waiting.ts"

const Lead = <M>(h: Html.H<M>, { example }: ErrorsData) =>
  h.header
    .class("manual-head")
    .children(
      PageTitle(h, { title: "Errors", href: DocsRoute.Errors.href() }),
      h.div
        .class("manual-words")
        .children(
          h.div
            .class("prose")
            .children(
              h.p.children(
                "Every error is a ",
                h.code("Schema.TaggedError"),
                ": a value with a tag and with what you need to act on it. It has a schema, so it also reaches a client on another computer as it is."
              ),
              h.p(
                "The type of an effect lists the ones that it can fail with. Answer one by its tag, and it leaves the type, so the compiler tells you which are left."
              )
            )
        ),
      example !== undefined &&
        h.div
          .class("manual-code")
          .children(
            h.figure
              .class("example")
              .children(h.figcaption(example.title), Sample(h, { key: "example", props: { code: example.code } }))
          )
    )

export const ErrorsNoDeps = Html.component({
  name: "Errors",
  model: Schema.Null,
  message: Schema.Never,
  queries: { errors: { query: GetErrors, args: () => ({}) } }
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: ({ queries }) => [untilRead(queries.errors)],
  head: () => [
    Head.title("Errors"),
    HtmlHead.meta({
      name: "description",
      content: "Every error of effect-comfy: what it carries, which calls can fail with it, and how to answer it."
    }),
    alternate(DocsRoute.Errors.href())
  ],
  view: (h) =>
    AsyncResult.match(h.queries.errors, {
      onInitial: () => h.div.class("page"),
      onFailure: () => h.div.class("page").children(h.h1("Errors"), h.p("The errors could not be read.")),
      onSuccess: ({ value }) => {
        const { fences, mishaps, names } = value
        const body = Array.map(mishaps, ({ errors, title }) =>
          h.section
            .key(title)
            .class("manual-group")
            .children(
              h.h2(title),
              ...Array.map(errors, ({ catching, from, id, to, ...each }) =>
                EntryView(h, { each, id, names, fences, home: { name: from, to }, catching })
              )
            )
        )
        return LongPage(h, {
          props: {
            groups: Array.map(mishaps, ({ errors, title }) => ({
              title,
              parts: Array.map(errors, ({ id, name }) => ({ id, name }))
            }))
          },
          slots: {
            beside: BackToAll(h),
            lead: Lead(h, value),
            body
          }
        })
      }
    })
})

export const Errors = ErrorsNoDeps.pipe(Component.provide(GetErrors.layer))

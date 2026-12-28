/** All guides, by what someone wants to do. */
import { Array, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { GetGuides } from "../../data/queries.ts"
import { untilRead } from "../../reference/waiting.ts"
import { type Entry, Section } from "../Guide.ts"
import { GuideLink } from "../GuideLink.ts"

const partsOf = (guides: ReadonlyArray<Entry>) =>
  Array.getSomes(
    Array.map(Section.literals, (title) => {
      const own = Array.filter(guides, ({ section }) => section === title)
      return Array.isReadonlyArrayNonEmpty(own) ? Option.some({ title, own }) : Option.none()
    })
  )

export const GuidesNoDeps = Html.component({
  name: "Guides",
  model: Schema.Null,
  message: Schema.Never,
  queries: { guides: { query: GetGuides, args: () => ({}) } }
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: ({ queries }) => [untilRead(queries.guides)],
  head: () => [
    Head.title("Guides"),
    HtmlHead.meta({
      name: "description",
      content: "What you can do with ComfyUI from TypeScript, one program at a time."
    })
  ],
  view: (h) =>
    h.div.class("guides").children(
      h.h1("Guides"),
      h.p
        .class("guides-lead")
        .children(
          "Each guide builds one program, step by step. You can run it on the page without installing ComfyUI."
        ),
      AsyncResult.match(h.queries.guides, {
        onInitial: () => null,
        onFailure: () => h.p("The list of guides did not load."),
        onSuccess: ({ value: [first, ...rest] }) => [
          first !== undefined && GuideLink(h, { key: first.id, props: { guide: first, isFirst: true } }),
          ...Array.map(partsOf(rest), ({ own, title }) =>
            h.section
              .key(title)
              .class("guides-part")
              .children(
                h.h2(title),
                h.ul
                  .class((own.length === 3 || own.length === 5) && "is-three")
                  .children(
                    Array.map(own, (guide) =>
                      h.li.key(guide.id).children(GuideLink(h, { key: guide.id, props: { guide } }))
                    )
                  )
              )
          )
        ]
      })
    )
})

export const Guides = GuidesNoDeps.pipe(Component.provide(GetGuides.layer))

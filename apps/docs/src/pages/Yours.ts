/** A workflow of your own on the workbench, or the place to open one. What you open stays in your browser. */
import { Array, DateTime, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import type { Card } from "../data/Opened.ts"
import { ChooseFile } from "../open/ChooseFile.ts"
import { engineLayer, Forget, GetOpened, GetShelf } from "../open/commands.ts"
import { Glance } from "../open/Glance.ts"
import { OpenedLead } from "../open/Lead.ts"
import { Place } from "../open/Place.ts"
import { Relatives } from "../recipe/Relatives.ts"
import { DocsRoute } from "../routes.ts"
import { buttonClass } from "../ui/Button.ts"
import { Icon } from "../ui/Icon.ts"
import { makeWorkbench } from "../workbench/Workbench.ts"

const OpenedView = makeWorkbench({
  name: "OpenedView",
  tidies: true,
  lead: (h, bench) => OpenedLead(h, bench),
  after: (h, { gpu, page: { near, recipe } }) => Relatives(h, { near, recipe, gpu })
}).pipe(Component.provide(engineLayer))

const Message = UiSchema.TaggedEnum({
  Started: {},
  ClickedForget: { id: Schema.String }
})

const Shelf = <M>(h: Html.H<M>, cards: ReadonlyArray<Card>, onForget: (id: string) => M) =>
  cards.length > 0 &&
  h.section
    .class("shelf")
    .attr("aria-labelledby", "shelf")
    .children(
      h.h2.attr("id", "shelf").children("Opened before"),
      h.ul.children(
        Array.map(cards, (card) =>
          h.li.key(card.id).children(
            h.a
              .class("shelf-card")
              .attr("href", DocsRoute.Yours.href({ search: { file: card.id } }))
              .children(
                Glance(h, card),
                h.span.children(
                  h.strong(card.recipe.title),
                  h.span.children(card.recipe.summary),
                  h.span.children(
                    `${card.recipe.nodes} nodes, ${DateTime.formatLocal(DateTime.makeUnsafe(card.at), { dateStyle: "medium" })}`
                  )
                )
              ),
            h.button
              .class("shelf-forget")
              .attrs({
                type: "button",
                "aria-label": `Take ${card.recipe.title} off the list`,
                title: "Take it off the list"
              })
              .on("click", onForget(card.id))
              .children(Icon(h, "close"))
          )
        )
      )
    )

export const YoursNoDeps = Html.component({
  name: "Yours",
  props: Schema.Struct({
    /** What it is called on the shelf. */
    file: Schema.optional(Schema.String)
  }),
  model: Schema.Struct({
    /** The page runs. Whoever wrote it before didn't know what is on the shelf. */
    started: Schema.Boolean
  }),
  message: Message,
  queries: {
    page: { query: GetOpened, args: ({ props: { file } }) => (file === undefined ? undefined : { id: file }) },
    shelf: { query: GetShelf, args: ({ model: { started } }) => (started ? {} : undefined) }
  }
}).make({
  init: ($) => $.set({ started: false }).run(HtmlCommand.waitForPaint(() => Message.Started())),
  update: {
    Started: ($) => $.evolve({ started: true }),
    ClickedForget: ($, { id }) => $.run(Forget.make({ id }).pipe(Command.asNoop))
  },
  head: ({ queries }) =>
    AsyncResult.isSuccess(queries.page)
      ? [Head.title(queries.page.value.recipe.title)]
      : [Head.title("Open your own workflow")],
  view: (h) => {
    const cards = AsyncResult.isSuccess(h.queries.shelf) ? h.queries.shelf.value : []
    /** The same two sides as a workflow has, to open the first one on. */
    const Empty = (title: string, words: string) =>
      h.div.class("viewer yours").children(
        h.div.class("sheet").children(
          h.header
            .class("lead")
            .children(
              h.h1(title),
              h.p.class("lead-summary").children(words),
              h.div
                .class("lead-actions")
                .children(
                  ChooseFile(h, { key: "choose", props: { class: buttonClass() }, slots: { inside: "Choose a file" } })
                )
            ),
          Shelf(h, cards, (id) => Message.ClickedForget({ id })),
          h.section
            .class("whence")
            .children(
              h.h2("Where to find one"),
              h.dl.children(
                h.dt("A picture"),
                h.dd.children(
                  "Anything in ComfyUI’s ",
                  h.code("output"),
                  " folder has the workflow inside that made it, as long as nobody saved it anew."
                ),
                h.dt("A file"),
                h.dd.children(
                  "In ComfyUI, choose Export in the Workflow menu. What you saved is in ",
                  h.code("user/default/workflows"),
                  "."
                ),
                h.dt("Text"),
                h.dd("Copy the JSON from wherever it is, and paste it on this page.")
              )
            )
        ),
        h.div.class("table canvas-scope").children(Place(h, { key: "place" }))
      )
    return h.props.file === undefined
      ? Empty(
          "Open a workflow of yours",
          "Drop a file anywhere on this site, or choose one: a JSON that ComfyUI saved, or a picture that it made. It stays in this browser."
        )
      : AsyncResult.match(h.queries.page, {
          onInitial: () =>
            h.div.class("viewer yours").children(h.div.class("sheet"), h.div.class("table canvas-scope")),
          onFailure: (result) =>
            Option.match(
              Option.filter(AsyncResult.error(result), ({ _tag }) => _tag === "CannotRead"),
              {
                onNone: () =>
                  Empty(
                    "This browser doesn’t have that file",
                    "A workflow that you open stays in the browser that you opened it in. Open the file again to see it here."
                  ),
                onSome: ({ message }) => Empty("This file can’t be opened", message)
              }
            ),
          onSuccess: ({ value }) => OpenedView(h, { key: value.recipe.id, props: value })
        })
  }
})

export const Yours = YoursNoDeps.pipe(Component.provide([GetOpened.layer, GetShelf.layer, Forget.layer]))

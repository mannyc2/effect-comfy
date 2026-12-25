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
import { IconButton } from "../ui/IconButton.ts"
import { Rows } from "../ui/Row.ts"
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
      Rows(
        h,
        Array.map(cards, (card) => ({
          key: card.id,
          href: DocsRoute.Yours.href({ search: { file: card.id } }),
          picture: Glance(h, card),
          name: card.recipe.title,
          words: card.recipe.summary,
          end: `${card.recipe.nodes} nodes, ${DateTime.formatLocal(DateTime.makeUnsafe(card.at), { dateStyle: "medium" })}`,
          action: IconButton(h, {
            icon: "close",
            name: `Take ${card.recipe.title} off the list`,
            onPress: onForget(card.id)
          })
        }))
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
    const { shelf } = h.queries
    const cards = AsyncResult.isSuccess(shelf) ? shelf.value : []
    const noShelf = Option.map(AsyncResult.error(shelf), ({ message }) =>
      h.section.class("shelf").children(h.p(message))
    )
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
          Option.getOrNull(noShelf),
          Shelf(h, cards, (id) => Message.ClickedForget({ id })),
          h.section
            .class("whence")
            .children(
              h.h2("Where to find one"),
              h.dl.children(
                h.dt("A picture"),
                h.dd.children(
                  "A PNG in ComfyUI’s ",
                  h.code("output"),
                  " folder has the workflow inside that made it, unless another program has saved it since."
                ),
                h.dt("A file"),
                h.dd.children(
                  "In ComfyUI, choose Export in the File menu. What you saved is in ",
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
          "Drop a file anywhere on this site, or choose one: a JSON that ComfyUI saved, or a PNG that it made. It doesn’t leave your browser."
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

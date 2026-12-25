import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlHead } from "effect/ui/html"
import type { Card } from "../data/Opened.ts"
import { GetCollection } from "../data/queries.ts"
import { GetShelf } from "../open/commands.ts"
import { WorkflowsRoute } from "../routes.ts"
import { Surface } from "../workflows/Surface.ts"

const none: ReadonlyArray<Card> = []

const Message = UiSchema.TaggedEnum({ Started: {} })

export const WorkflowsNoDeps = Html.component({
  name: "Workflows",
  props: Schema.Struct({
    route: WorkflowsRoute,
    /** The recipe that someone comes back from. */
    from: Schema.optional(Schema.String)
  }),
  model: Schema.Struct({
    /** The page runs. Whoever wrote it before didn't know what is on the shelf. */
    started: Schema.Boolean
  }),
  message: Message,
  queries: {
    collection: { query: GetCollection, args: () => ({}) },
    shelf: { query: GetShelf, args: ({ model: { started } }) => (started ? {} : undefined) }
  }
}).make({
  init: ($) => $.set({ started: false }).run(HtmlCommand.waitForPaint(() => Message.Started())),
  update: { Started: ($) => $.set({ started: true }) },
  head: () => [
    Head.title("Workflows"),
    HtmlHead.meta({
      name: "description",
      content: "The best ComfyUI workflow for what you want to make, on the GPU you have, in the time you want to wait."
    })
  ],
  view: (h) =>
    AsyncResult.match(h.queries.collection, {
      onInitial: () => h.div.class("surface"),
      onFailure: () => h.p.class("page").children("The workflows couldn’t be loaded. Try again in a moment."),
      onSuccess: ({ value }) => {
        const { from, route } = h.props
        const own = AsyncResult.isSuccess(h.queries.shelf) ? h.queries.shelf.value : none
        return Surface(h, { key: "surface", props: { route, from, recipes: value.recipes, own } })
      }
    })
})

export const Workflows = WorkflowsNoDeps.pipe(Component.provide([GetCollection.layer, GetShelf.layer]))

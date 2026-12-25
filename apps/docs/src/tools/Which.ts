/** Which workflow a tool is used on, as a word in a sentence: one that someone opened, or one of the site. */
import { Array, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { Collection } from "../data/Collection.ts"
import type { Card } from "../data/Opened.ts"
import { GetCollection } from "../data/queries.ts"
import { GetShelf } from "../open/commands.ts"
import { Pick, type PickOption } from "../ui/Pick.ts"

const Message = UiSchema.TaggedEnum({
  /** Someone is about to choose another one, for which the page has to know them all. */
  CameNear: {},
  Picked: { value: Schema.String }
})

const optionsOf = (cards: ReadonlyArray<Card>, recipes: Collection["recipes"]): ReadonlyArray<PickOption> => [
  ...Array.map(cards, ({ id, recipe }) => ({ value: id, label: recipe.title, note: "yours" })),
  ...Array.map(
    Array.filter(recipes, ({ coded }) => coded),
    ({ id, nodes, title }) => ({ value: id, label: title, note: `${nodes} nodes` })
  )
]

export const WhichNoDeps = Html.component({
  name: "Which",
  props: Schema.Struct({ id: Schema.String, title: Schema.String }),
  model: Schema.Struct({ isNear: Schema.Boolean }),
  message: Message,
  events: UiSchema.TaggedEnum({ Picked: { id: Schema.String } }),
  queries: {
    collection: { query: GetCollection, args: ({ model: { isNear } }) => (isNear ? {} : undefined) },
    shelf: { query: GetShelf, args: ({ model: { isNear } }) => (isNear ? {} : undefined) }
  }
}).make({
  init: () => ({ isNear: false }),
  update: {
    CameNear: ($) => ($.model.isNear ? $.model : $.evolve({ isNear: true })),
    Picked: ($, { value }) => (value === $.props.id ? $.model : $.emit({ _tag: "Picked", id: value }))
  },
  view: (h) => {
    const { id, title } = h.props
    const { collection, shelf } = h.queries
    const options = optionsOf(
      AsyncResult.isSuccess(shelf) ? shelf.value : [],
      AsyncResult.isSuccess(collection) ? collection.value.recipes : []
    )
    return h.span
      .class("which")
      .on("pointerenter", Message.CameNear())
      .on("focusin", Message.CameNear())
      .children(
        Pick(h, {
          key: "pick",
          props: {
            name: "The workflow",
            value: id,
            options: Array.some(options, ({ value }) => value === id)
              ? options
              : [{ value: id, label: title }, ...options]
          },
          onEmit: { Picked: ({ value }) => Message.Picked({ value }) }
        })
      )
  }
})

export const Which = WhichNoDeps.pipe(Component.provide([GetCollection.layer, GetShelf.layer]))

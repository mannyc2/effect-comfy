/** Puts layers together: a service, what gives it, and what that needs in turn. */
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { DocsRoute, LayersRoute } from "../../routes.ts"
import { Arrive } from "../Arrive.ts"
import { Asked, Composer } from "../layers/Composer.ts"
import { Services } from "../layers/Services.ts"
import { alternate } from "../../ui/AsText.ts"
import { PageTitle } from "../PageTitle.ts"
import { GetLayers } from "../queries.ts"
import { untilRead } from "../waiting.ts"

const Message = UiSchema.TaggedEnum({
  Arrived: {},
  Asked: { asked: Asked }
})

export const LayersNoDeps = Html.component({
  name: "Layers",
  props: Schema.Struct({ route: LayersRoute }),
  model: Schema.Struct({
    /** The build writes the page for what most programs need. Only the address in a browser has more. */
    isHere: Schema.Boolean
  }),
  message: Message,
  queries: { layers: { query: GetLayers, args: () => ({}) } }
}).make({
  init: ($) => $.set({ isHere: false }).run(Arrive.make().pipe(Command.map(() => Message.Arrived()))),
  update: ($, message) =>
    Message.match(message, {
      Arrived: () => $.evolve({ isHere: true }),
      Asked: ({ asked }) => $.set($.model).run(Router.patchSearch(DocsRoute, $.props.route, asked).pipe(Command.asNoop))
    }),
  subscriptions: ({ queries }) => [untilRead(queries.layers)],
  head: () => [
    Head.title("Layers"),
    HtmlHead.meta({
      name: "description",
      content: "Choose what your program needs, and get the layers of effect-comfy that give it, put together."
    }),
    alternate(DocsRoute.Layers.href())
  ],
  view: (h, { isHere }) =>
    AsyncResult.match(h.queries.layers, {
      onInitial: () => h.div.class("page"),
      onFailure: () => h.div.class("page").children(h.h1("Layers"), h.p("The layers could not be read.")),
      onSuccess: ({ value }) =>
        h.div.class("layers").children(
          PageTitle(h, { title: "Layers", href: DocsRoute.Layers.href() }),
          h.p
            .class("layers-lead")
            .children(
              "A program says which services it needs, and a layer gives them. Many layers need others in turn."
            ),
          Composer(h, {
            key: "composer",
            props: { data: value, asked: isHere ? h.props.route.search : {} },
            onEmit: { Asked: ({ asked }) => Message.Asked({ asked }) }
          }),
          Services(h, value)
        )
    })
})

export const Layers = LayersNoDeps.pipe(Component.provide(GetLayers.layer))

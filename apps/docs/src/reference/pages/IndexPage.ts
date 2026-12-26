/** Every module of the library, and what finds an export by its name or by what its type says. */
import { Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { DocsRoute, ReferenceRoute } from "../../routes.ts"
import { Answers, countOf } from "../Answers.ts"
import { answersTo, isAsked } from "../asked.ts"
import { Finder, Part } from "../Finder.ts"
import { Modules } from "../Modules.ts"
import { Aloud } from "../../ui/Aloud.ts"
import { alternate } from "../../ui/AsText.ts"
import { PageTitle } from "../PageTitle.ts"
import { standing } from "../standing.ts"
import { GetIndex, GetListing } from "../queries.ts"
import { Arrive } from "../Arrive.ts"

const Message = UiSchema.TaggedEnum({
  Arrived: {},
  Asked: { part: Part, value: Schema.String },
  StartedOver: {},
  /** The filters are to be there, or not any more. */
  Opened: { isOpen: Schema.Boolean },
  AskedForAll: {}
})

const nothing = {
  find: undefined,
  kind: undefined,
  since: undefined,
  takes: undefined,
  gives: undefined,
  fails: undefined,
  needs: undefined
}

export const ReferenceNoDeps = Html.component({
  name: "Reference",
  props: Schema.Struct({ route: ReferenceRoute }),
  model: Schema.Struct({
    /** The build writes the page without a question, which only the address in a browser has. */
    isHere: Schema.Boolean,
    isLong: Schema.Boolean,
    isOpen: Schema.Boolean
  }),
  message: Message,
  queries: {
    index: { query: GetIndex, args: () => ({}) },
    listing: { query: GetListing, args: ({ model }) => (model.isHere ? {} : undefined), restore: false }
  }
}).make({
  init: ($) =>
    $.set({ isHere: false, isLong: false, isOpen: false }).run(
      Arrive.make().pipe(Command.map(() => Message.Arrived()))
    ),
  update: ($, message) =>
    Message.match(message, {
      Arrived: () => $.evolve({ isHere: true }),
      Asked: ({ part, value }) =>
        // Someone has the filter that they came for.
        $.evolve({ isLong: false, isOpen: part === "find" && $.model.isOpen }).run(
          Router.patchSearch(DocsRoute, $.props.route, { [part]: value === "" ? undefined : value }).pipe(
            Command.asNoop
          )
        ),
      StartedOver: () =>
        $.evolve({ isLong: false, isOpen: false }).run(
          Router.patchSearch(DocsRoute, $.props.route, nothing).pipe(Command.asNoop)
        ),
      Opened: ({ isOpen }) => $.evolve({ isOpen }),
      AskedForAll: () => $.evolve({ isLong: true })
    }),
  head: () => [
    Head.title("Reference"),
    HtmlHead.meta({
      name: "description",
      content: "Every export of effect-comfy: what it takes and gives, how it can fail and what it needs."
    }),
    alternate(DocsRoute.Reference.href())
  ],
  view: (h, { isHere, isLong, isOpen }) =>
    AsyncResult.match(h.queries.index, {
      onInitial: () => h.div.class("page"),
      onFailure: () => h.div.class("page").children(h.h1("Reference"), h.p("The reference could not be read.")),
      onSuccess: ({ value: index }) => {
        const asked = isHere ? h.props.route.search : {}
        const listing = AsyncResult.value(h.queries.listing)
        return h.div.class("reference").children(
          PageTitle(h, { title: "Reference", href: DocsRoute.Reference.href() }),
          h.p.class("page-lead").children(standing(index)),
          Finder(h, {
            asked,
            listing,
            version: index.version,
            isOpen,
            onOpen: (next) => Message.Opened({ isOpen: next }),
            onAsk: (part, value) => Message.Asked({ part, value }),
            onReset: Message.StartedOver()
          }),
          Aloud(
            h,
            isAsked(asked)
              ? Option.getOrUndefined(Option.map(listing, (all) => countOf(answersTo(all, asked).length)))
              : undefined
          ),
          isAsked(asked)
            ? Option.match(listing, {
                onNone: () =>
                  AsyncResult.isFailure(h.queries.listing) &&
                  h.p.class("answers").children("The exports couldn\u2019t be loaded. Try again in a moment."),
                onSome: (all) =>
                  Answers(h, {
                    listing: all,
                    asked,
                    isLong,
                    onAll: Message.AskedForAll()
                  })
              })
            : Modules(h, index)
        )
      }
    })
})

export const Reference = ReferenceNoDeps.pipe(Component.provide([GetIndex.layer, GetListing.layer]))

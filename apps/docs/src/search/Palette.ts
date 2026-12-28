/**
 * Finds everything on the site by its name: pages, exports, errors, commands,
 * workflows and node classes. It loads when someone first searches.
 */
import { Array, Effect, Option, Predicate, Schema, String } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Query, Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Combobox, Dialog } from "effect/ui/kit"
import { FocusHere } from "../app/FocusLinked.ts"
import { PageMissing, reader } from "../data/Pages.ts"
import { Aloud } from "../ui/Aloud.ts"
import { Button } from "../ui/Button.ts"
import { Icon } from "../ui/Icon.ts"
import { iconButton } from "../ui/IconButton.ts"
import { AreaId, areas, Entries, type Entry } from "./Entry.ts"
import { marked } from "./marked.ts"
import { type Area, nearestOf, resultsOf } from "./results.ts"

const Areas = Schema.Array(Schema.Struct({ id: AreaId, entries: Entries }))

class GetAreas extends Query.Service<GetAreas>()("docs/search/GetAreas", {
  success: Areas,
  error: PageMissing,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      reader(Entries),
      (read) => () =>
        Effect.forEach(areas, ({ id }) => Effect.map(read(`search/${id}`), (entries) => ({ id, entries })), {
          concurrency: 8
        })
    )
  )
}

class AskAgain extends Command.Service<AskAgain>()("docs/search/AskAgain", { invalidates: () => [GetAreas] }) {
  static readonly layer = this.toLayer(() => Effect.void)
}

class GoTo extends Command.Service<GoTo>()("docs/search/GoTo", { args: { href: Schema.String } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      ({ navigate }) =>
        ({ href }) =>
          Effect.asVoid(navigate(href))
    )
  )
}

const Message = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Picked: { value: Schema.String },
  WentAway: {},
  AskedAgain: {},
  Closed: {}
})

const titleOf = (id: string): string =>
  Option.match(
    Array.findFirst(areas, (area) => area.id === id),
    { onNone: () => id, onSome: ({ title }) => title }
  )

const isCode = (id: string) => Array.some(areas, (area) => area.id === id && area.isCode)

/** Two areas can lead to one address, and an area can have two names for it. */
const valueOf = (id: AreaId, { href, title }: Entry): string => `${id} ${href} ${title}`

/** There can be more of them than there is room for. */
const shownOf = (count: number): string => (count === 1 ? "One result shown" : `${count} results shown`)

/** The title with the typed words marked in it. */
const Title = <M>(h: Html.H<M>, title: string, typed: string) =>
  h.span.children(
    Array.map(marked(title, typed), ({ isMarked, text }, index) =>
      isMarked ? h.mark.key(`${index}`).children(text) : h.span.key(`${index}`).children(text)
    )
  )

export const PaletteNoDeps = Html.component({
  name: "Palette",
  props: Schema.Struct({ open: Schema.Boolean }),
  model: Schema.Struct({
    typed: Schema.String,
    /** Someone goes to what they found. The page that they come to has the focus, and not what opened this. */
    leads: Schema.Boolean
  }),
  message: Message,
  events: UiSchema.TaggedEnum({ Closed: {} }),
  queries: { areas: { query: GetAreas, args: () => ({}), restore: false } }
}).make({
  init: () => ({ typed: "", leads: false }),
  update: ($, message) =>
    Message.match(message, {
      Typed: ({ text }) => $.evolve({ typed: text }),
      WentAway: () => ($.model.leads ? $.run(FocusHere.make().pipe(Command.asNoop)) : $.model),
      AskedAgain: () => $.run(AskAgain.make().pipe(Command.asNoop)),
      Closed: () => $.set({ typed: "", leads: false }).emit({ _tag: "Closed" }),
      Picked: ({ value }) => {
        const [, href = "/"] = String.split(value, " ")
        return $.set({ typed: "", leads: true }).run(GoTo.make({ href }).pipe(Command.asNoop)).emit({ _tag: "Closed" })
      }
    }),
  view: (h, { leads, typed }) => {
    const asked = h.queries.areas
    const all: ReadonlyArray<Area> = Option.getOrElse(AsyncResult.value(asked), () => [])
    const isTyped = String.trim(typed) !== ""
    const found = isTyped ? resultsOf(typed, all) : Array.filter(all, ({ id }) => id === "pages")
    const nearest = found.length === 0 ? nearestOf(typed, all) : Option.none()
    const shown = Option.match(nearest, { onNone: () => found, onSome: ({ areas: near }) => near })
    const meant = Option.match(nearest, { onNone: () => typed, onSome: ({ words }) => words })
    const partly = Option.map(
      Option.filter(nearest, ({ isAll }) => !isAll),
      ({ words }) => `Nothing here has all of that. This is for “${words}”.`
    )
    const byValue = new Map(
      Array.flatMap(shown, ({ entries, id }) => Array.map(entries, (entry) => [valueOf(id, entry), entry] as const))
    )
    const items = Array.flatMap(shown, ({ entries, id }) =>
      Array.map(entries, (entry) => ({ value: valueOf(id, entry), label: entry.title, group: id }))
    )

    /** What stands in for the list while it is empty. */
    const Instead = () =>
      AsyncResult.isSuccess(asked)
        ? isTyped && "Nothing here has that name."
        : AsyncResult.isFailure(asked) && !asked.waiting
          ? [
              "The search did not load. ",
              Button(h, { look: "word", onPress: Message.AskedAgain() }).children("Try again")
            ]
          : "Loading"

    const Row = (id: string, { says, section, title }: Entry) => [
      h.span.class("search-title", isCode(id) && "is-code").children(Title(h, title, meant)),
      h.span.class("search-section").children(section),
      says !== undefined && h.span.class("search-says").children(says)
    ]

    return Dialog(h, {
      props: { open: h.props.open, finalFocus: !leads },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.Closed(),
        Settled: ({ open }) => (open ? undefined : Message.WentAway())
      },
      view: (dialog) =>
        h.div.class("search-dialog").children(
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("search-back")),
            dialog.viewport(h.div.class("search-window")).children(
              dialog.popup(h.div.class("search-over").attr("aria-label", "Search")).children(
                Combobox(h, {
                  props: {
                    open: false,
                    inline: true,
                    autoHighlight: true,
                    filter: "none",
                    value: null,
                    inputValue: typed,
                    items
                  },
                  onEmit: {
                    RequestedInputValue: ({ inputValue, reason }) =>
                      reason === "item-press" ? undefined : Message.Typed({ text: inputValue }),
                    Picked: ({ value }) => (Predicate.isString(value) ? Message.Picked({ value }) : undefined),
                    RequestedOpen: () => undefined,
                    RequestedClose: () => undefined,
                    Highlighted: () => undefined,
                    Settled: () => undefined
                  },
                  view: (combobox) =>
                    h.div
                      .class("search")
                      .children(
                        h.div
                          .class("search-head")
                          .children(
                            Icon(h, "search"),
                            combobox.input(
                              dialog.initialFocus(
                                h.input
                                  .class("search-input")
                                  .attrs({ "aria-label": "Search", placeholder: "Search", spellcheck: "false" })
                              )
                            ),
                            dialog.close(iconButton(h, { name: "Close" })).children(Icon(h, "close"))
                          ),
                        combobox.empty(h.div.class("search-none")).children(Instead()),
                        Option.isSome(partly) && h.p.class("search-partly").children(partly.value),
                        Aloud(
                          h,
                          isTyped && items.length > 0
                            ? Array.join([...Option.toArray(partly), shownOf(items.length)], " ")
                            : undefined
                        ),
                        combobox
                          .list(h.div.class("search-results"))
                          .children(
                            Array.map(combobox.groups, ({ items: own, key = "" }) =>
                              combobox
                                .group({ element: h.div.key(key).class("search-group"), group: key })
                                .children(
                                  combobox
                                    .groupLabel({ element: h.div.class("search-area"), group: key })
                                    .children(titleOf(key)),
                                  ...Array.flatMap(own, ({ value }) =>
                                    Option.toArray(
                                      Option.map(Option.fromNullishOr(byValue.get(value)), (entry) =>
                                        combobox
                                          .item({ element: h.div.class("search-hit"), value })
                                          .children(...Row(key, entry))
                                      )
                                    )
                                  )
                                )
                            )
                          )
                      )
                })
              )
            )
          )
        )
    })
  }
})

export const Palette = PaletteNoDeps.pipe(Component.provide([GetAreas.layer, AskAgain.layer, GoTo.layer]))

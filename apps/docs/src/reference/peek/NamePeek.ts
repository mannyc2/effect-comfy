/** What a name is, beside a link to it, on every page of the site. */
import { Array, Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { PreviewCard } from "effect/ui/kit"
import { CodeBlock } from "../../ui/Code.ts"
import type { Known, Named } from "../Data.ts"
import { NameLink, Says } from "../Name.ts"
import { GetKnown } from "../queries.ts"
import { card, FollowLinks, Pointed } from "./Following.ts"
import { fileOf } from "./known.ts"

const Message = UiSchema.TaggedEnum({
  PointedAt: { pointed: Schema.NullOr(Pointed) },
  Closed: {},
  Settled: { open: Schema.Boolean }
})

/** How many names a list in it shows. */
const most = 4

const List = <M>(h: Html.H<M>, words: string, names: ReadonlyArray<Named>) =>
  h.p
    .class("name-card-list")
    .children(
      `${words} `,
      ...Array.flatMap(names.slice(0, most), ({ name, to }, index) => [
        ...(index === 0 ? [] : [", "]),
        h.code.key(to).children(NameLink(h, { name, to }))
      ]),
      names.length > most && ` and ${names.length - most} more`
    )

const Card = <M>(h: Html.H<M>, { from, name, provided = [], reasons = [], says, shape }: Known) => [
  h.p.class("name-card-head").children(h.strong(name), h.span.children(from)),
  says.length > 0 && h.p.children(Says(h, says)),
  shape !== undefined && CodeBlock(h, shape),
  provided.length > 0 && List(h, "Provided by", provided),
  reasons.length > 0 && List(h, "Its reason is one of", reasons)
]

export const NamePeekNoDeps = Html.component({
  name: "NamePeek",
  model: Schema.Struct({
    /** The last one that was pointed at. It stays while the card closes. */
    pointed: Schema.NullOr(Pointed),
    open: Schema.Boolean
  }),
  message: Message,
  queries: {
    known: {
      query: GetKnown,
      args: ({ model }) =>
        Option.getOrUndefined(
          Option.map(
            Option.flatMap(Option.fromNullishOr(model.pointed), ({ to }) => fileOf(to)),
            (file) => ({ file })
          )
        ),
      restore: false
    }
  }
}).make({
  init: () => ({ pointed: null, open: false }),
  update: {
    PointedAt: ($, { pointed }) => (pointed === null ? $.evolve({ open: false }) : $.set({ pointed, open: true })),
    Closed: ($) => $.evolve({ open: false }),
    Settled: ($, { open }) => (open ? $.model : $.evolve({ pointed: null }))
  },
  view: (h, { open, pointed }) => {
    const known = Option.flatMap(
      Option.all({ pointed: Option.fromNullishOr(pointed), names: AsyncResult.value(h.queries.known) }),
      ({ names, pointed: at }) => Record.get(names, at.to)
    )
    return h.div
      .class("names")
      .onMount(FollowLinks().pipe(Mount.map((next) => Message.PointedAt({ pointed: next }))))
      .children(
        PreviewCard(h, {
          key: "card",
          props: {
            open: open && Option.isSome(known),
            anchor: pointed?.at,
            side: "bottom",
            align: "start",
            sideOffset: 7,
            alignOffset: -12,
            collisionPadding: 12,
            positionMethod: "fixed"
          },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => Message.Closed(),
            Settled: ({ open: isOpen }) => Message.Settled({ open: isOpen })
          },
          view: (preview) =>
            h.div.children(
              preview
                .portal(h.div)
                ?.children(
                  preview
                    .positioner(h.div)
                    .children(
                      preview
                        .popup(h.div.class("popup", card))
                        .children(Option.match(known, { onNone: () => null, onSome: (each) => Card(h, each) }))
                    )
                )
            )
        })
      )
  }
})

export const NamePeek = NamePeekNoDeps.pipe(Component.provide(GetKnown.layer))

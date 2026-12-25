/** What a link leads to, beside it, on every page of the site: a name of the reference, a guide or a workflow. */
import { Array, Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { PreviewCard } from "effect/ui/kit"
import { GetKnown } from "../reference/queries.ts"
import { NameCard, PageCard } from "./cards.ts"
import { card, FollowLinks, Pointed } from "./Following.ts"
import { GetFound } from "./GetFound.ts"
import { areaOf, namesOf } from "./leads.ts"

const Message = UiSchema.TaggedEnum({
  PointedAt: { pointed: Schema.NullOr(Pointed) },
  Closed: {},
  Settled: { open: Schema.Boolean }
})

const leadOf = <A>(pointed: Pointed | null, read: (to: string) => Option.Option<A>): Option.Option<A> =>
  Option.flatMap(Option.fromNullOr(pointed), ({ to }) => read(to))

export const LinkPeekNoDeps = Html.component({
  name: "LinkPeek",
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
            leadOf(model.pointed, (to) => namesOf(to)),
            (file) => ({ file })
          )
        ),
      restore: false
    },
    found: {
      query: GetFound,
      args: ({ model }) =>
        Option.getOrUndefined(
          Option.map(
            leadOf(model.pointed, (to) => areaOf(to)),
            (area) => ({ area })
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
    const to = pointed?.to ?? ""
    const name = Option.map(
      Option.flatMap(AsyncResult.value(h.queries.known), (names) => Record.get(names, to)),
      (known) => NameCard(h, known)
    )
    const page = Option.flatMap(
      Option.all({ area: areaOf(to), found: AsyncResult.value(h.queries.found) }),
      ({ area, found }) => {
        const about = Array.filter(found, ({ href }) => href === to)
        return Array.isReadonlyArrayNonEmpty(about)
          ? Option.some(PageCard(h, { area, about, hasPicture: pointed?.isPictured === false }))
          : Option.none()
      }
    )
    const inside = Option.orElse(name, () => page)
    return h.div
      .class("links")
      .onMount(FollowLinks().pipe(Mount.map((next) => Message.PointedAt({ pointed: next }))))
      .children(
        PreviewCard(h, {
          key: "card",
          props: {
            open: open && Option.isSome(inside),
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
                    .children(preview.popup(h.div.class("popup", card)).children(Option.getOrNull(inside)))
                )
            )
        })
      )
  }
})

export const LinkPeek = LinkPeekNoDeps.pipe(Component.provide([GetKnown.layer, GetFound.layer]))

/** A guide in the list of all of them, with its idea drawn. The drawing plays once when someone points at it. */
import { Array, Effect, Option, Record, Schema, Stream } from "effect"
import { DiagramView } from "effect-diagram/ui"
import { Mount, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { saysAll } from "../peek/Following.ts"
import { DocsRoute } from "../routes.ts"
import { Goes } from "../ui/Goes.ts"
import { Entry } from "./Guide.ts"
import { durationOf, momentOf } from "./ideas/idea.ts"
import { ideas } from "./ideas/ideas.ts"

const Message = UiSchema.TaggedEnum({
  Met: {},
  Ticked: { delta: Schema.Finite },
  AskedForLess: { isStill: Schema.Boolean }
})

/**
 * Says once that the drawing is in sight with its pictures there: of the first
 * guide for everybody, and of the others where nobody can point at them.
 */
const InSight = Mount.makeStream(
  "InSight",
  { args: { isFirst: Schema.Boolean } },
  (element: HTMLElement, { isFirst }) => {
    if (!isFirst && matchMedia("(hover: hover)").matches) {
      return Stream.empty
    }
    const inSight = Effect.callback<void>((resume) => {
      const observer = new IntersectionObserver(
        (entries) => {
          if (Array.some(entries, ({ isIntersecting }) => isIntersecting)) {
            observer.disconnect()
            resume(Effect.void)
          }
        },
        // Whatever the size of the window, this is about when someone looks at it.
        { rootMargin: "-20% 0px -30%", threshold: 0.5 }
      )
      observer.observe(element)
      return Effect.sync(() => observer.disconnect())
    })
    return Stream.fromEffect(Effect.andThen(inSight, Effect.sleep(isFirst ? "700 millis" : "150 millis")))
  }
)

export const GuideLink = Html.component({
  name: "GuideLink",
  props: Schema.Struct({
    guide: Entry,
    /** The one to begin with, which says more about itself. */
    isFirst: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({
    /** How long the drawing has been playing, or nothing when it doesn't. */
    now: Schema.NullOr(Schema.Finite),
    isStill: Schema.Boolean
  }),
  message: Message
}).make({
  init: () => ({ now: null, isStill: false }),
  update: {
    Met: ($) => ($.model.isStill || $.model.now !== null ? $.model : $.evolve({ now: 0 })),
    Ticked: ($, { delta }) => {
      // A page that was out of sight goes on from where it was.
      const now = ($.model.now ?? 0) + Math.min(delta, 100)
      const isOver = Option.match(Record.get(ideas, $.props.guide.id), {
        onNone: () => true,
        onSome: (idea) => now >= durationOf(idea)
      })
      return $.evolve({ now: isOver ? null : now })
    },
    AskedForLess: ($, { isStill }) => $.evolve({ isStill, now: isStill ? null : $.model.now })
  },
  subscriptions: ({ model }) => [
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isStill) => Message.AskedForLess({ isStill })),
    model.now !== null && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { now }) => {
    const { guide, isFirst = false } = h.props
    const href = DocsRoute.Guide.href({ params: { id: guide.id } })
    return h.article
      .class("guide-link goes-from", isFirst && "is-first")
      .on("pointerenter", Message.Met())
      .on("focusin", Message.Met())
      .children(
        h.div.class("guide-link-words").children(
          h[isFirst ? "h2" : "h3"].children(
            h.a
              .class("guide-link-to")
              .attrs({ href, ...saysAll })
              .children(guide.title, Goes(h))
          ),
          h.p(guide.summary)
        ),
        Option.match(Record.get(ideas, guide.id), {
          onNone: () => null,
          onSome: (idea) =>
            h.div
              .class("idea")
              .attr("aria-hidden", "true")
              .onMount(InSight({ isFirst }).pipe(Mount.map(() => Message.Met())))
              .children(DiagramView(h, now === null ? idea.rest : momentOf(idea, now), { scheme: "auto" }))
        }),
        isFirst &&
          h.ol.children(
            Array.map(guide.steps, ({ id, title }) =>
              h.li.key(id).children(h.a.attr("href", `${href}#${id}`).children(title))
            )
          )
      )
  }
})

/** A picture that a program wrote again and again. It comes about once more when someone sees it. */
import { Array, Effect, Option, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Icon } from "../ui/Icon.ts"
import { Frame } from "./Guide.ts"

const Message = UiSchema.TaggedEnum({ Started: {}, Ticked: { delta: Schema.Finite } })

/** Once it is in view, with all of its pictures there. Someone who wants less motion has only the last one. */
const Seen = Mount.makeStream(
  "Seen",
  { args: { hrefs: Schema.Array(Schema.String) } },
  (element: HTMLElement, { hrefs }) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return Stream.empty
    }
    const inView = Effect.callback<void>((resume) => {
      const observer = new IntersectionObserver(
        (entries) => {
          if (Array.some(entries, ({ isIntersecting }) => isIntersecting)) {
            observer.disconnect()
            resume(Effect.void)
          }
        },
        { threshold: 0.6 }
      )
      observer.observe(element)
      return Effect.sync(() => observer.disconnect())
    })
    const loaded = Effect.forEach(
      hrefs,
      (href) =>
        Effect.ignore(
          Effect.tryPromise({
            try: () => {
              const image = new Image()
              image.src = href
              return image.decode()
            },
            catch: () => href
          })
        ),
      { concurrency: 8, discard: true }
    )
    return Stream.fromEffect(Effect.andThen(inView, loaded))
  }
)

export const Developing = Html.component({
  name: "Developing",
  props: Schema.Struct({ name: Schema.String, frames: Schema.NonEmptyArray(Frame) }),
  /** How long it has been going, or nothing once it is done. */
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: Message
}).make({
  init: () => ({ now: null }),
  update: {
    Started: ($) => $.evolve({ now: 0 }),
    Ticked: ($, { delta }) => {
      const now = ($.model.now ?? 0) + Math.min(delta, 100)
      return $.evolve({ now: now > Array.lastNonEmpty($.props.frames).at ? null : now })
    }
  },
  subscriptions: ({ model }) => [
    model.now !== null && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { now }) => {
    const { frames, name } = h.props
    const last = Array.lastNonEmpty(frames)
    const { href } =
      now === null
        ? last
        : Option.getOrElse(
            Array.findLast(frames, ({ at }) => at <= now),
            () => Array.headNonEmpty(frames)
          )
    return h.figure
      .onMount(Seen({ hrefs: Array.map(frames, (frame) => frame.href) }).pipe(Mount.map(() => Message.Started())))
      .children(
        h.img.attrs({ src: href, alt: "", width: "1024", height: "1024" }),
        h.figcaption.children(
          name,
          h.button
            .class("result-again", now !== null && "is-playing")
            .attr("type", "button")
            .on("click", Message.Started())
            .children(Icon(h, "play"), "Play it again")
        )
      )
  }
})

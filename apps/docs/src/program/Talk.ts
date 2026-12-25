/** What a program and ComfyUI say to each other, drawn up to where the run is. From program to program, what they say changes places. */
import { Array, Effect, Function, Queue, Schema, Stream } from "effect"
import { Curve, type Scene, Transition } from "effect-diagram"
import { DiagramView } from "effect-diagram/ui"
import { Mount, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Talk as TalkOf } from "./talking.ts"
import { talkScene } from "./talkScene.ts"

/** How wide it is, now and whenever that changes. */
const Width = Mount.makeStream("Width", {}, (element: HTMLElement) =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const sizes = new ResizeObserver(([entry]) => {
          if (entry !== undefined && entry.contentRect.width > 0) {
            Queue.offerUnsafe(queue, Math.round(entry.contentRect.width))
          }
        })
        sizes.observe(element)
        return sizes
      }),
      (sizes) => Effect.sync(() => sizes.disconnect())
    )
  ).pipe(Stream.changes)
)

/** What to draw until it is known how wide it is: one for wide figures, and one for a phone. */
const guesses = [632, 350] as const

/** All that was said, with room for so many lines. */
const Said = Schema.Struct({ id: Schema.String, talk: TalkOf, lines: Schema.Int })
type Said = typeof Said.Type

const saidIn = ({ id, whole }: { readonly id: string; readonly whole: TalkOf }): Said => ({
  id,
  talk: whole,
  lines: whole.lines.length
})

const Message = UiSchema.TaggedEnum({
  Measured: { width: Schema.Finite },
  Changed: {},
  Ticked: { delta: Schema.Finite },
  AskedForLess: { isStill: Schema.Boolean }
})

const takes = 650
const past = Number.MAX_SAFE_INTEGER

/** From all that one said to all that the other did. A frame asks for the same way again. */
const wayOf = Function.memoize((from: Said) =>
  Function.memoize((to: Said) => {
    const ways = new Map<number, ReturnType<typeof Transition.between>>()
    return (width: number) => {
      const sceneOf = ({ lines, talk }: Said) => talkScene(talk, { at: past, lines, width })
      const way =
        ways.get(width) ?? Transition.between(sceneOf(from), sceneOf(to), { duration: takes, curve: Curve.easeInOut })
      ways.set(width, way)
      return way
    }
  })
)

export const Talk = Html.component({
  name: "Talk",
  props: Schema.Struct({
    /** The program that it is of. */
    id: Schema.String,
    /** All that was said by the end of the run that the site's build made. */
    whole: TalkOf,
    /** What was said so far, and where the run is, for a run that isn't at its end. */
    now: Schema.optional(Schema.Struct({ talk: TalkOf, at: Schema.Finite }))
  }),
  model: Schema.Struct({
    width: Schema.NullOr(Schema.Finite),
    /** What is drawn when nothing moves, and what was before that while it goes from there. */
    shown: Said,
    from: Schema.NullOr(Said),
    moved: Schema.Finite,
    isStill: Schema.Boolean
  }),
  message: Message
}).make({
  init: ({ props }) => ({ width: null, shown: saidIn(props), from: null, moved: 0, isStill: false }),
  update: {
    Measured: ($, { width }) => $.evolve({ width }),
    Changed: ($) =>
      $.model.shown.id === $.props.id
        ? $.model
        : $.evolve({ shown: saidIn($.props), from: $.model.isStill ? null : $.model.shown, moved: 0 }),
    Ticked: ($, { delta }) => {
      const moved = $.model.moved + Math.min(delta, 100)
      return $.evolve(moved >= takes ? { from: null, moved: 0 } : { moved })
    },
    AskedForLess: ($, { isStill }) => $.evolve({ isStill, ...(isStill && { from: null }) })
  },
  subscriptions: ({ model, props }) => [
    Subscription.make("changed", props.id, () => Stream.succeed(Message.Changed())),
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isStill) => Message.AskedForLess({ isStill })),
    model.from !== null && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { from, isStill, moved, shown, width }) => {
    const { id, now, whole } = h.props
    const lines = Math.max(whole.lines.length, now?.talk.lines.length ?? 0)
    const sceneAt = (wide: number): Scene.Scene => {
      if (shown.id !== id) {
        // It is told of the change in a moment, and goes there from here.
        return talkScene(shown.talk, { at: past, lines: shown.lines, width: wide })
      }
      if (now !== undefined) {
        return talkScene(now.talk, { at: isStill ? past : now.at, lines, width: wide })
      }
      return from === null ? talkScene(whole, { at: past, lines, width: wide }) : wayOf(from)(shown)(wide).sample(moved)
    }
    const said = now?.talk ?? whole
    return h.div
      .class("program-talk")
      .onMount(Width({}).pipe(Mount.map((wide) => Message.Measured({ width: wide }))))
      .children(
        Array.map(width === null ? guesses : [width], (wide) =>
          h.div
            .key(width === null ? `${wide}` : "measured")
            .class("talk", width === null && (wide > 400 ? "for-wide" : "for-narrow"))
            .attr("aria-hidden", "true")
            .children(DiagramView(h, sceneAt(wide), { scheme: "auto" }))
        ),
        h.ol
          .class("talk-words")
          .attr("aria-label", "What your program and ComfyUI say to each other")
          .children(
            Array.map(said.lines, ({ asks, isAside, isLost, tells }, index) =>
              h.li
                .key(`${index}`)
                .children(
                  Array.join(
                    [
                      ...(asks === null ? [] : [isAside ? `${asks}.` : `Your program: ${asks}`]),
                      ...(tells === null ? [] : [`ComfyUI: ${tells}.`]),
                      ...(isLost ? ["This gets lost."] : [])
                    ],
                    " "
                  )
                )
            )
          )
      )
  }
})

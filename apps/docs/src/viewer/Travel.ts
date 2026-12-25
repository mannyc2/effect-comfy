/**
 * The outer canvas on its way from one arrangement to another: each node goes
 * from where it was to where it is to be, and the wires bend along.
 */
import { Option, Schema } from "effect"
import { Curve, Scene, Transition } from "effect-diagram"
import { DiagramView } from "effect-diagram/ui"
import { UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { type Box, Level } from "../data/Doc.ts"
import { named } from "../diagram/named.ts"
import { tied } from "../diagram/tied.ts"
import { bare } from "./bare.ts"
import { duration, shareAt } from "./pace.ts"

type Way = (ms: number) => Scene.Scene

const ways = new WeakMap<Level, WeakMap<Level, Way>>()

/** Both drawings with one corner and one size, so that a point is at the same place in the two. */
const wayBetween = (from: Level, to: Level): Way => {
  const known = ways.get(from) ?? new WeakMap<Level, Way>()
  ways.set(from, known)
  const make = (): Way => {
    const [first, last] = [
      named(bare(from)),
      named(
        Scene.modify(
          Scene.translate(bare(to), {
            x: to.drawing.at.x - from.drawing.at.x,
            y: to.drawing.at.y - from.drawing.at.y
          }),
          () => ({ width: from.drawing.scene.width, height: from.drawing.scene.height })
        )
      )
    ]
    const transition = Transition.between(first, last, { duration, curve: Curve.easeInOut })
    const tie = tied(first, last)
    return (ms) => tie(transition.sample(ms), shareAt(ms))
  }
  const way = known.get(to) ?? make()
  known.set(to, way)
  return way
}

const boxAt = (from: Box, to: Box, share: number): Box => {
  const between = (one: number, other: number) => one + (other - one) * share
  return {
    x: between(from.x, to.x),
    y: between(from.y, to.y),
    width: between(from.width, to.width),
    height: between(from.height, to.height)
  }
}

const Message = UiSchema.TaggedEnum({
  Ticked: { delta: Schema.Finite },
  AskedForLess: {}
})

export const Travel = Html.component({
  name: "Travel",
  props: Schema.Struct({
    from: Level,
    to: Level,
    /** What the workflow made. It goes along with the node that shows it. */
    picture: Schema.NullOr(Schema.String)
  }),
  /** The first frame takes as long as it takes to find the way, so the time counts from the second. */
  model: Schema.Struct({ at: Schema.NullOr(Schema.Finite) }),
  message: Message,
  events: UiSchema.TaggedEnum({ Arrived: {} })
}).make({
  init: () => ({ at: null }),
  update: {
    Ticked: ($, { delta }) => {
      const at = $.model.at === null ? 0 : $.model.at + Math.min(delta, 250)
      return at >= duration ? $.evolve({ at: duration }).emit({ _tag: "Arrived" }) : $.evolve({ at })
    },
    AskedForLess: ($) => $.evolve({ at: duration }).emit({ _tag: "Arrived" })
  },
  subscriptions: ({ model }) => [
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isLess) =>
      isLess ? Message.AskedForLess() : undefined
    ),
    model.at !== duration && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { at }) => {
    const { from, picture, to } = h.props
    const ms = at ?? 0
    const share = shareAt(ms)
    const shown = Option.all([Option.fromUndefinedOr(from.result), Option.fromUndefinedOr(to.result)])
    return h.div.children(
      h.div
        .class("drawing")
        .attr("aria-hidden", "true")
        .style({ left: `${from.drawing.at.x}px`, top: `${from.drawing.at.y}px` })
        .children(DiagramView(h, wayBetween(from, to)(ms), { scheme: "dark" })),
      Option.getOrUndefined(
        Option.map(shown, ([before, after]) => {
          const box = boxAt(before.box, after.box, share)
          return (
            picture !== null &&
            h.img
              .class("made")
              .attrs({ src: picture, alt: "" })
              .style({
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.width}px`,
                height: `${box.height}px`
              })
          )
        })
      )
    )
  }
})

/**
 * A drawing that follows what it shows. Given its next form, it goes there in
 * a moment, the way that `between` says, and at once for those who don't want
 * to see things move.
 */
import { Array, Schema, Stream, Predicate } from "effect"
import { Motion, Scene, Transition } from "effect-diagram"
import { DiagramView } from "effect-diagram/ui"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"

/** The way from one form to the next, or none where it is just there. */
export interface Way {
  readonly durationMs: number
  readonly sample: (ms: number) => Scene.Scene
}
export type Between = (from: Scene.Scene, to: Scene.Scene) => Way | undefined

const partsOf = ({ marks }: Scene.Scene): ReadonlyArray<string> =>
  Array.dedupe(Array.map(marks, ({ id, part }) => part ?? id))

/** What is new is drawn in: a line from where it starts, and the rest with it. */
export const grows: Between = (from, to) => {
  const added = Array.difference(partsOf(to), partsOf(from))
  return Array.isReadonlyArrayNonEmpty(added)
    ? Motion.timeline([
        { _tag: "Show", scene: to },
        { _tag: "Reveal", targets: added, duration: 320 }
      ])
    : undefined
}

/** What is in both goes from its old place to its new one, and the rest fades out and in. */
export const slides: Between = (from, to) => Transition.between(from, to, { duration: 700 })

const Drawn = Schema.declare(Scene.isScene)
const Message = UiSchema.TaggedEnum({
  Changed: {},
  Ticked: { delta: Schema.Finite },
  AskedForLess: { isStill: Schema.Boolean }
})

const ways = new WeakMap<Scene.Scene, WeakMap<Scene.Scene, Way | undefined>>()

/** A frame needs the same way again. */
const wayOf = (between: Between, from: Scene.Scene, to: Scene.Scene): Way | undefined => {
  const known = ways.get(from) ?? new WeakMap<Scene.Scene, Way | undefined>()
  ways.set(from, known)
  if (!known.has(to)) {
    known.set(to, between(from, to))
  }
  return known.get(to)
}

/** The drawing at this moment, which can be on its way. */
const shown = (
  { at, from, to }: { readonly from?: Scene.Scene | undefined; readonly to: Scene.Scene; readonly at: number },
  between: Between
): Scene.Scene => (from === undefined ? undefined : wayOf(between, from, to))?.sample(at) ?? to

export const Moving = Html.component({
  name: "Moving",
  props: Schema.Struct({
    scene: Drawn,
    /** Changes with the scene. */
    version: Schema.Union([Schema.Finite, Schema.String]),
    between: Schema.declare((u): u is Between => Predicate.isFunction(u)),
    label: Schema.String,
    /** Dark for what is on the canvas. On paper, a drawing goes with the page. */
    scheme: Schema.optional(Schema.Literals(["auto", "dark"]))
  }),
  model: Schema.Struct({
    from: Schema.optional(Drawn),
    to: Drawn,
    at: Schema.Finite,
    isStill: Schema.Boolean
  }),
  message: Message
}).make({
  init: ({ props }) => ({ to: props.scene, at: 0, isStill: false }),
  update: {
    Changed: ($) =>
      $.model.to === $.props.scene
        ? $.model
        : $.evolve({
            from: $.model.isStill ? undefined : shown($.model, $.props.between),
            to: $.props.scene,
            at: 0
          }),
    Ticked: ($, { delta }) => {
      const { at, from, to } = $.model
      // A page that was out of sight goes on from where it was, and a slow machine still gets there in time.
      const after = at + Math.min(delta, 250)
      const way = from === undefined ? undefined : wayOf($.props.between, from, to)
      return $.evolve({ at: after, from: way === undefined || after >= way.durationMs ? undefined : from })
    },
    AskedForLess: ($, { isStill }) => $.evolve({ isStill })
  },
  subscriptions: ({ model, props }) => [
    Subscription.make("changed", props.version, () => Stream.succeed(Message.Changed())),
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isStill) => Message.AskedForLess({ isStill })),
    model.from !== undefined && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, model) => {
    const { between, label, scheme = "auto" } = h.props
    const scene = shown(model, between)
    return h.div
      .class("moving")
      .style({ "--ratio": `${scene.width / scene.height}` })
      .children(DiagramView(h, scene, { label, scheme }))
  }
})

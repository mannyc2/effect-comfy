/** Two workflows that were compared: what is different on paper, and the graph of both beside it, which turns from one into the other. */
import { Array, Option, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlKeyboard, HtmlSubscription } from "effect/ui/html"
import { Recipe } from "../../data/Collection.ts"
import { Card } from "../../data/Opened.ts"
import { Glance } from "../../open/Glance.ts"
import { Button } from "../../ui/Button.ts"
import { Cable } from "../../ui/Cable.ts"
import { Icon, type IconName } from "../../ui/Icon.ts"
import { FrameOf } from "../../viewer/Camera.ts"
import { Shot } from "../../workflows/Shot.ts"
import { Comparison } from "./Comparison.ts"
import { DifferenceRef, Differences, hunkOf } from "./Differences.ts"
import { boxOf, closeUp, endAt, Graph, type Handlers, wholeOf } from "./Graph.ts"
import { stopOf, stops, Turn } from "./Turn.ts"
import { areStrangers, namesOf } from "./words.ts"

const Stop = Schema.Literals(["a", "both", "b"])

/** One of the two, as the page has it before anything is compared. */
export const Shown = Schema.Struct({
  recipe: Recipe,
  /** Someone opened it here. */
  card: Schema.optional(Card),
  /** What tells it from the other, in a few words. */
  says: Schema.String
})
export type Shown = typeof Shown.Type

const Message = UiSchema.TaggedEnum({
  Ticked: { delta: Schema.Finite },
  AskedForLess: { isStill: Schema.Boolean },
  Moved: { share: Schema.Finite },
  Landed: { stop: Stop },
  Picked: { id: Schema.String, on: Schema.Literals(["paper", "canvas"]) },
  Pointed: { id: Schema.String },
  Left: {},
  PressedNothing: {},
  MovedCamera: { frame: FrameOf },
  ClickedZoom: { times: Schema.Finite },
  ClickedFit: {},
  ClickedMore: {},
  Showed: {},
  Changed: {}
})
type Message = typeof Message.Type

const onPaper: Handlers<Message> = {
  onPick: (id) => Message.Picked({ id, on: "paper" }),
  onPoint: (id) => Message.Pointed({ id }),
  onLeave: Message.Left()
}
const onCanvas: Handlers<Message> = { ...onPaper, onPick: (id) => Message.Picked({ id, on: "canvas" }) }

const lens: ReadonlyArray<readonly [IconName, string, Message]> = [
  ["plus", "Closer", Message.ClickedZoom({ times: 1.5 })],
  ["minus", "Farther", Message.ClickedZoom({ times: 1 / 1.5 })],
  ["fit", "All of it", Message.ClickedFit()]
]

const back = HtmlKeyboard.shortcuts([{ key: "Escape", message: Message.PressedNothing() }])

/** So many differences can be looked through. Of two that are strangers, nobody wants to see them all. */
const most = { usual: 24, strangers: 0 }

/** How much of the rest of the way it goes in this time. */
const pace = 130
const near = 0.004

export const Comparing = Html.component({
  name: "Comparing",
  props: Schema.Struct({
    a: Shown,
    b: Shown,
    /** None while it is being made. */
    comparison: Schema.optional(Comparison),
    /** One of them alone, or both. */
    show: Schema.optional(Schema.Literals(["a", "b"])),
    /** The part that someone looks at. */
    at: Schema.optional(Schema.String)
  }),
  model: Schema.Struct({
    /** How far it is from the first to the second. */
    share: Schema.Finite,
    isHeld: Schema.Boolean,
    isStill: Schema.Boolean,
    pointed: Schema.NullOr(Schema.String),
    moved: Schema.NullOr(FrameOf),
    isAll: Schema.Boolean
  }),
  message: Message,
  events: UiSchema.TaggedEnum({
    Showed: { show: Schema.optional(Schema.Literals(["a", "b"])) },
    LookedAt: { at: Schema.optional(Schema.String) }
  }),
  // Over the differences, in place of them while there are none yet, and under them.
  slots: ["lead", "instead", "after"]
}).make({
  init: ({ props }) => ({
    share: stops[stopOf(props.show)],
    isHeld: false,
    isStill: false,
    pointed: null,
    moved: null,
    isAll: false
  }),
  update: ($, message) => {
    const { at, comparison, show } = $.props
    const { share } = $.model
    const target = stops[stopOf(show)]
    return Message.match(message, {
      Ticked: ({ delta }) => {
        const next = target + (share - target) * Math.exp(-Math.min(delta, 100) / pace)
        return $.evolve({ share: Math.abs(next - target) < near ? target : next })
      },
      AskedForLess: ({ isStill }) => $.evolve({ isStill }),
      Moved: ({ share: next }) => $.evolve({ share: next, isHeld: true }),
      Landed: ({ stop }) => {
        const next = $.evolve({ isHeld: false, ...($.model.isStill && { share: stops[stop] }) })
        return next.emit({ _tag: "Showed", show: stop === "both" ? undefined : stop })
      },
      Picked: ({ id, on }) => {
        const chosen = at === id ? undefined : id
        const next = $.evolve({ moved: null, pointed: null }).emit({ _tag: "LookedAt", at: chosen })
        const hunk = Option.filter(
          Option.flatMap(Option.fromUndefinedOr(comparison), (each) => hunkOf(each, id)),
          () => on === "canvas" && chosen !== undefined
        )
        return Option.match(hunk, {
          onNone: () => next,
          onSome: ({ parts: [first] }) =>
            next.run(
              HtmlCommand.scrollIntoView(DifferenceRef.at(first), () => Message.Showed(), {
                behavior: "smooth",
                block: "nearest"
              })
            )
        })
      },
      Showed: () => $.model,
      Changed: () => $.evolve({ moved: null, pointed: null, isAll: false }),
      Pointed: ({ id }) => $.evolve({ pointed: id }),
      Left: () => $.evolve({ pointed: null }),
      PressedNothing: () => (at === undefined ? $.model : $.evolve({ moved: null }).emit({ _tag: "LookedAt", at: undefined })),
      MovedCamera: ({ frame }) => $.evolve({ moved: frame }),
      ClickedZoom: ({ times }) => {
        if (comparison === undefined) {
          return $.model
        }
        const { height, most: closest, width, ...middle } = $.model.moved ?? frameFor(comparison, at, share)
        return $.evolve({
          moved: { ...middle, width: width / times, height: height / times, most: closest * Math.max(1, times) }
        })
      },
      ClickedFit: () => $.evolve({ moved: null }).emit({ _tag: "LookedAt", at: undefined }),
      ClickedMore: () => $.evolve({ isAll: true })
    })
  },
  subscriptions: ({ model, props }) => [
    // Another pair is another graph, in which the camera begins anew.
    Subscription.make("changed", `${props.a.recipe.id} ${props.b.recipe.id}`, () =>
      Stream.succeed(Message.Changed())
    ),
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isStill) => Message.AskedForLess({ isStill })),
    !model.isHeld &&
      model.share !== stops[stopOf(props.show)] &&
      HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { isAll, moved, pointed: over, share }) => {
    const { a, at, b, comparison, show } = h.props
    const titles = { a: a.recipe.title, b: b.recipe.title }
    const pictureOf = ({ card, recipe }: Shown) =>
      card === undefined ? Shot(h, recipe, { sizes: "160px", alt: `What ${recipe.title} makes` }) : Glance(h, card)
    const turn = Turn(h, {
      a: { title: titles.a, says: a.says, picture: pictureOf(a) },
      b: { title: titles.b, says: b.says, picture: pictureOf(b) },
      share,
      stop: stopOf(show),
      onMove: (next) => Message.Moved({ share: next }),
      onLand: (next) => Message.Landed({ stop: next })
    })
    const page = h.div
      .class("viewer compare")
      .on("keydown", (each) => back(each))
      .style({ "--share": `${share}` })
    if (comparison === undefined) {
      return page.children(
        h.slots.lead,
        h.div.class("compare-list").children(h.slots.instead, h.slots.after),
        h.div.class("table canvas-scope").children(h.div.class("stage"), turn)
      )
    }
    const { hunks, parts } = comparison
    const chosen = Array.some(parts, ({ id }) => id === at) ? at : undefined
    const pointed = over === null || over === chosen ? undefined : over
    const limit = isAll ? hunks.length : areStrangers(comparison) ? most.strangers : most.usual
    const told = Option.flatMap(Option.fromUndefinedOr(pointed ?? chosen), (id) =>
      Option.map(hunkOf(comparison, id), ({ parts: [first] }) => ({ id, first }))
    )
    const isTold = Option.exists(told, ({ first }) =>
      Array.some(Array.take(hunks, limit), (hunk) => hunk.parts[0] === first)
    )
    const same = Array.filter(parts, ({ matter }) => matter === undefined)
    return page.children(
      h.slots.lead,
      h.div.class("compare-list").children(
        Differences(h, { comparison, most: limit, chosen, pointed, titles, handlers: onPaper }),
        hunks.length > limit &&
          Button(h, { look: "outline", onPress: Message.ClickedMore() }).children(
            limit === 0 ? `Show all ${hunks.length} differences` : `Show ${hunks.length - limit} more`
          ),
        h.p.class("compare-same").children(
          hunks.length === 0
            ? "The two are the same, node by node."
            : same.length === 0
              ? ""
              : `The rest is the same in both: ${namesOf(
                  Array.map(same, ({ title }) => title),
                  8
                )}.`,
          ...Array.map([a, b] as const, ({ recipe: { title } }, index) => {
            const { off } = index === 0 ? comparison.a : comparison.b
            return off.length === 0 ? "" : ` ${title} also has ${namesOf(off, 4)}, behind a switch that is off.`
          })
        ),
        h.slots.after
      ),
      h.div.class("table canvas-scope").children(
        Graph(h, {
          comparison,
          share,
          frame: moved ?? frameFor(comparison, chosen, share),
          chosen,
          pointed,
          handlers: onCanvas,
          onMove: (frame) => Message.MovedCamera({ frame }),
          onLeaveAll: Message.PressedNothing(),
          names: titles
        }),
        h.div
          .class("lens")
          .attrs({ role: "group", "aria-label": "Zoom" })
          .children(
            Array.map(lens, ([icon, name, message]) =>
              h.button
                .key(icon)
                .attrs({ type: "button", "aria-label": name, title: name })
                .on("click", message)
                .children(Icon(h, icon))
            )
          ),
        turn
      ),
      Cable(h, {
        from: isTold ? `[data-part="${Option.getOrUndefined(told)?.first ?? ""}"] > .difference-end` : ":not(*)",
        to: isTold ? Option.map(told, ({ id }) => endAt(id)) : Option.none(),
        wire: Option.getOrElse(
          Option.flatMap(told, ({ id }) =>
            Option.map(
              Array.findFirst(parts, (part) => part.id === id),
              ({ type }) => type
            )
          ),
          () => ""
        )
      })
    )
  }
})

const frameFor = (comparison: Comparison, at: string | undefined, share: number) =>
  Option.match(
    Option.flatMap(Option.fromUndefinedOr(at), (id) => boxOf(comparison, id, share)),
    { onNone: () => wholeOf(comparison), onSome: (box) => closeUp(box) }
  )


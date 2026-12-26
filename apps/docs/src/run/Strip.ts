/**
 * A run along a clock, as a player shows it: a line with a stretch for each
 * node in the color of what it puts out, a button, and the time. The playhead
 * can be dragged, and the clock stands while someone holds it. Whoever shows
 * the strip says where the run is and whether it goes on, and hears each step
 * that a replay comes to. In a live run the playhead glides on by itself, but
 * never past the step that the run is at.
 */
import { Array, Option, Predicate, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Slider } from "effect/ui/kit"
import { clock, spoken } from "../data/Time.ts"
import { IconButton } from "../ui/IconButton.ts"
import { around, isOver, Moment, momentAt, Recording, same } from "./Recording.ts"
import { Stretches } from "./Stretches.ts"

/** A node of the run, as the strip writes it. */
const Named = Schema.Struct({ id: Schema.String, title: Schema.String, type: Schema.String })
export type Named = typeof Named.Type

const Message = UiSchema.TaggedEnum({
  Ticked: { delta: Schema.Finite },
  Dragged: { at: Schema.Finite },
  LetGo: { at: Schema.Finite },
  PressedPlay: {}
})

// A tab that comes back from the background has one very long frame.
const longestFrame = 100

const Line = <M>(h: Html.H<M>, { seconds, spans }: Recording, names: ReadonlyArray<Named>) => {
  const known = new Map(Array.map(names, (each) => [each.id, each] as const))
  return Stretches(h, {
    lasts: seconds,
    nodes: Array.map(spans, ({ from, node, steps, to }) => {
      const { title = "", type = "" } = known.get(node) ?? {}
      return { from, to, steps, title, type }
    })
  })
}

/** Where the playhead is, from 0 to 1: at the step that the run is at, whatever it was moved to before. */
const within = ({ now, recording }: { readonly now: Moment; readonly recording: Recording }, at: number): number => {
  const [from, to] = around(recording, now)
  return Math.min(to, Math.max(from, at * recording.seconds)) / (recording.seconds || 1)
}

export const Strip = Html.component({
  name: "Strip",
  props: Schema.Struct({
    recording: Recording,
    /** How many times as fast as it went it plays. */
    rate: Schema.Finite,
    names: Schema.Array(Named),
    mode: Schema.Literals(["live", "replay", "still"]),
    /** It happens somewhere else, so nobody here can move its clock, and it can be stopped but not paused. */
    isFixed: Schema.Boolean,
    now: Moment,
    /** Why its clock stands, while it does. */
    waits: Schema.optional(Schema.String),
    broke: Schema.Boolean
  }),
  model: Schema.Struct({
    at: Schema.Finite,
    /** Someone has the playhead. */
    isHeld: Schema.Boolean
  }),
  message: Message,
  events: UiSchema.TaggedEnum({
    RequestedPlay: {},
    RequestedPause: {},
    /** The clock is at another step, by itself or because someone moved it there. */
    Reached: { moment: Moment, isByHand: Schema.Boolean },
    /** Whoever moved the clock is done with that. */
    LetGo: { moment: Moment }
  })
}).make({
  init: ($) => ({ at: within($.props, 0), isHeld: false }),
  update: ($, message) => {
    const { isFixed, mode, now, rate, recording } = $.props
    const moveTo = (at: number, isByHand: boolean) => {
      const after = momentAt(recording, at * recording.seconds)
      const next = $.evolve({ at, isHeld: isByHand })
      return same(now, after) ? next : next.emit({ _tag: "Reached", moment: after, isByHand })
    }
    return Message.match(message, {
      Ticked: ({ delta }) => {
        const from = within($.props, $.model.at)
        const at = from + ((Math.min(delta, longestFrame) / 1000) * rate) / (recording.seconds || 1)
        return mode === "live" ? $.evolve({ at: within($.props, at) }) : moveTo(Math.min(1, at), false)
      },
      Dragged: ({ at }) => (isFixed ? $.model : moveTo(at, true)),
      LetGo: ({ at }) =>
        isFixed
          ? $.model
          : $.evolve({ at, isHeld: false }).emit({
              _tag: "LetGo",
              moment: momentAt(recording, at * recording.seconds)
            }),
      PressedPlay: () => $.emit(mode === "still" ? { _tag: "RequestedPlay" } : { _tag: "RequestedPause" })
    })
  },
  subscriptions: ({ model, props }) => [
    props.mode !== "still" && !model.isHeld && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, model) => {
    const { broke, isFixed, mode, names, now: moment, rate, recording, waits } = h.props
    const { seconds } = recording
    const at = within(h.props, model.at)
    const isPlaying = mode !== "still"
    const isAtEnd = isOver(recording, moment)
    const name = Option.match(Array.get(recording.spans, moment.over), {
      onNone: () => "",
      onSome: ({ node }) =>
        Option.match(
          Array.findFirst(names, ({ id }) => id === node),
          { onNone: () => "", onSome: ({ title }) => title }
        )
    })
    const [passed, whole] = clock(at * seconds, seconds)
    return h.div
      .class("strip")
      .attrs({
        role: "group",
        "aria-label": "A run of the workflow",
        "data-end": isAtEnd ? "" : undefined,
        "data-broke": broke ? "" : undefined,
        "data-moving": model.isHeld ? "" : undefined
      })
      .children(
        Slider(h, {
          props: { value: at, min: 0, max: 1, step: 0.001, largeStep: 0.05, disabled: isFixed },
          onEmit: {
            Moved: ({ value }) => (Predicate.isNumber(value) ? Message.Dragged({ at: value }) : undefined),
            Committed: ({ value }) => (Predicate.isNumber(value) ? Message.LetGo({ at: value }) : undefined)
          },
          view: (slider) =>
            slider.root(h.div.class("strip-root")).children(
              slider.control(h.div.class("strip-control")).children(
                slider.track(h.div.class("strip-track")).children(
                  h.lazy(Line, recording, names),
                  h.div.class("strip-rest").style({ "--at": `${at}` }),
                  slider.thumb({
                    element: h.div.class("strip-head"),
                    input: h.input.attrs({
                      "aria-label": "Where the run is",
                      "aria-valuetext": `${spoken(at * seconds)}, ${name === "" ? "the end" : name}`
                    })
                  })
                )
              )
            )
        }),
        h.div.class("strip-start").children(
          IconButton(h, {
            icon: isPlaying ? (isFixed ? "stop" : "pause") : "play",
            name: isPlaying ? (isFixed ? "Stop the run" : "Pause") : "Play",
            onPress: Message.PressedPlay()
          }).class("strip-play"),
          h.p.class("strip-time").children(
            h.strong(passed),
            ` / ${whole}`,
            rate > 1.05 &&
              h.span
                .class("strip-rate")
                .attr("data-tip", "It plays faster than the run was")
                .children(`${rate < 10 ? rate.toFixed(1) : Math.round(rate)}\u{d7}`)
          ),
          h.p.class("strip-node").children(model.isHeld ? name : (waits ?? name))
        ),
        isPlaying &&
          h.div
            .key("line")
            .class("strip-line")
            .attr("aria-hidden", "true")
            .style({ "--at": `${at}` })
      )
  }
})

/**
 * A run along a clock, with a stretch for each node in the color of what it
 * puts out. The playhead can be dragged. Whoever shows the strip says where
 * the run is and whether it goes on, and hears each step that a replay comes
 * to. In a live run the playhead glides on by itself, but never past the step
 * that the run is at. Its button is over the canvas above it, as a video has
 * it: there while someone points at that, or gets to it with the keyboard.
 */
import { Array, Option, Schema, Predicate } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Slider } from "effect/ui/kit"
import { short, spoken } from "../data/Time.ts"
import { Icon } from "../ui/Icon.ts"
import { around, isOver, Moment, momentAt, Recording, same, type Span } from "./Recording.ts"

/** A node of the run, as the strip writes it. */
const Named = Schema.Struct({ id: Schema.String, title: Schema.String, type: Schema.String })
export type Named = typeof Named.Type

const Message = UiSchema.TaggedEnum({
  Ticked: { delta: Schema.Finite },
  Dragged: { at: Schema.Finite },
  PressedPlay: {}
})

// A tab that comes back from the background has one very long frame.
const longestFrame = 100

const Stretch = <M>(h: Html.H<M>, { from, node, steps, to }: Span, seconds: number, named: Named | undefined) =>
  h.div
    .key(node)
    .class("stretch")
    .attrs({ "data-wire": named?.type, "data-steps": steps > 1 && steps <= 60 ? "" : undefined })
    .style({ "--from": `${from / seconds}`, "--share": `${(to - from) / seconds}`, "--steps": `${steps}` })
    .children(h.span.children(named?.title ?? ""))

const Stretches = <M>(h: Html.H<M>, { seconds, spans }: Recording, names: ReadonlyArray<Named>) => {
  const known = new Map(Array.map(names, (each) => [each.id, each] as const))
  return h.div.class("stretches").children(Array.map(spans, (span) => Stretch(h, span, seconds, known.get(span.node))))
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
    now: Moment,
    /** Why its clock stands, while it does. */
    waits: Schema.optional(Schema.String),
    /** Nothing else has run since, so the run can be gone through again. */
    broke: Schema.Boolean
  }),
  model: Schema.Struct({ at: Schema.Finite }),
  message: Message,
  // After how long it took: what it took that on.
  slots: ["on"],
  events: UiSchema.TaggedEnum({ RequestedPlay: {}, RequestedPause: {}, Reached: { moment: Moment } })
}).make({
  init: ($) => ({ at: within($.props, 0) }),
  update: ($, message) => {
    const { mode, now, rate, recording } = $.props
    const moveTo = (at: number) => {
      const after = momentAt(recording, at * recording.seconds)
      const next = $.evolve({ at })
      return same(now, after) ? next : next.emit({ _tag: "Reached", moment: after })
    }
    return Message.match(message, {
      Ticked: ({ delta }) => {
        const from = within($.props, $.model.at)
        const at = from + ((Math.min(delta, longestFrame) / 1000) * rate) / (recording.seconds || 1)
        return mode === "live" ? $.evolve({ at: within($.props, at) }) : moveTo(Math.min(1, at))
      },
      Dragged: ({ at }) => (mode === "live" ? $.model : moveTo(at)),
      PressedPlay: () => $.emit(mode === "still" ? { _tag: "RequestedPlay" } : { _tag: "RequestedPause" })
    })
  },
  subscriptions: ({ props }) => [
    props.mode !== "still" && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, model) => {
    const { broke, mode, names, now: moment, rate, recording, waits } = h.props
    const { seconds } = recording
    const at = within(h.props, model.at)
    const playing = mode !== "still"
    const isAtEnd = isOver(recording, moment)
    const name = Option.match(Array.get(recording.spans, moment.over), {
      onNone: () => "the end",
      onSome: ({ node }) =>
        Option.match(
          Array.findFirst(names, ({ id }) => id === node),
          { onNone: () => "a node", onSome: ({ title }) => title }
        )
    })
    return h.div
      .class("strip")
      .attrs({
        role: "group",
        "aria-label": "A run of the workflow",
        "data-end": isAtEnd ? "" : undefined,
        "data-broke": broke ? "" : undefined
      })
      .children(
        h.button
          .class("strip-play")
          .attrs({
            type: "button",
            "aria-label": mode === "live" ? "Stop the run" : playing ? "Pause" : isAtEnd ? "Run it" : "Go on"
          })
          .on("click", Message.PressedPlay())
          .children(Icon(h, mode === "live" ? "stop" : playing ? "pause" : "play")),
        Slider(h, {
          props: { value: at, min: 0, max: 1, step: 0.001, largeStep: 0.05 },
          onEmit: {
            Moved: ({ value }) => (Predicate.isNumber(value) ? Message.Dragged({ at: value }) : undefined),
            Committed: () => undefined
          },
          view: (slider) =>
            slider.root(h.div.class("strip-root")).children(
              slider.control(h.div.class("strip-control")).children(
                slider.track(h.div.class("strip-track")).children(
                  h.lazy(Stretches, recording, names),
                  h.div.class("strip-rest").style({ "--at": `${at}` }),
                  slider.thumb({
                    element: h.div.class("strip-head"),
                    input: h.input.attrs({
                      "aria-label": "Where the run is",
                      "aria-valuetext": `${spoken(at * seconds)}, ${name}`
                    })
                  })
                )
              )
            )
        }),
        h.div
          .class("strip-time")
          .children(
            h.strong(isAtEnd ? short(seconds) : `${(at * seconds).toFixed(seconds < 20 ? 1 : 0)}\u{a0}s`),
            waits !== undefined
              ? h.span.children(waits)
              : rate > 1.05 && !isAtEnd
                ? h.span.children(`${rate < 10 ? rate.toFixed(1) : Math.round(rate)}\u{d7} as fast`)
                : h.slots.on
          )
      )
  }
})

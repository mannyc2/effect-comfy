/**
 * What a run tells a program, to look at: the picture on its way, and when
 * each thing was told. The program that hears it is behind the other name.
 */
import { Array, Option, Schema } from "effect"
import { UiSchema, type View } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Program as ProgramOf } from "../program/Output.ts"
import { Program } from "../program/Program.ts"
import { Stretches } from "../run/Stretches.ts"
import { Button } from "../ui/Button.ts"
import { Develop } from "../viewer/Develop.ts"
import { type Heard, heardOf, until } from "./heard.ts"
import { FigureView, Views } from "./Views.ts"

const Message = UiSchema.TaggedEnum({
  PickedView: { view: FigureView },
  ClickedPlay: {},
  ClickedStop: {},
  Ticked: { delta: Schema.Finite }
})

const Lane = <M>(h: Html.H<M>, name: string, says: string, marks: View.Children<M, never>) =>
  h.li
    .key(name)
    .class("follow-lane")
    .children(
      h.span.class("follow-name").children(name),
      h.span
        .class("follow-track")
        .attr("aria-hidden", "true")
        .children(...marks),
      h.span.class("follow-says").children(says)
    )

const Lanes = <M>(h: Html.H<M>, { file, lasts, nodes, queued, steps }: Heard) => {
  const place = (at: number) => ({ "--from": `${at / lasts}` })
  const Tick = (at: number) => h.span.key(`${at}`).class("follow-tick").style(place(at))
  return h.ol.class("follow-lanes").children(
    Lane(
      h,
      "Queue",
      Option.match(queued, { onNone: () => "", onSome: () => "Next in line" }),
      Array.map(Option.toArray(queued), (at) => Tick(at))
    ),
    Lane(h, "Node", Option.match(Array.last(nodes), { onNone: () => "", onSome: ({ name }) => name }), [
      Stretches(h, {
        lasts: lasts / 1000,
        nodes: Array.map(nodes, ({ from, name, to, type }) => ({
          title: name,
          type,
          from: from / 1000,
          to: to / 1000,
          steps: Array.filter(steps, ({ at }) => at > from && at <= to).length
        }))
      })
    ]),
    Lane(
      h,
      "Step",
      Option.match(Array.last(steps), { onNone: () => "", onSome: ({ of, step }) => `${step} of ${of}` }),
      Array.map(steps, ({ at }) => Tick(at))
    ),
    Lane(
      h,
      "File",
      Option.match(file, { onNone: () => "", onSome: ({ path }) => path }),
      Array.map(Option.toArray(file), ({ at }) => Tick(at))
    )
  )
}

export const Follow = Html.component({
  name: "Follow",
  props: ProgramOf,
  model: Schema.Struct({
    view: FigureView,
    /** How long it has been playing, in milliseconds, or nothing at its end. */
    now: Schema.NullOr(Schema.Finite)
  }),
  message: Message
}).make({
  init: () => ({ view: "demo" as const, now: null }),
  update: {
    PickedView: ($, { view }) => $.set({ view, now: null }),
    ClickedPlay: ($) => $.evolve({ now: 0 }),
    ClickedStop: ($) => $.evolve({ now: null }),
    Ticked: ($, { delta }) => {
      // A page that was out of sight goes on from where it was.
      const now = ($.model.now ?? 0) + Math.min(delta, 100)
      return $.evolve({ now: now >= heardOf($.props.outputs).lasts ? null : now })
    }
  },
  subscriptions: ({ model }) => [
    model.now !== null && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { now, view }) => {
    const whole = heardOf(h.props.outputs)
    const heard = until(whole, now ?? whole.lasts)
    const isPlaying = now !== null
    const share = Option.match(heard.file, {
      onSome: () => 1,
      onNone: () => Option.match(Array.last(heard.steps), { onNone: () => 0, onSome: ({ of, step }) => step / of })
    })
    return h.div.class("follow").children(
      h.div.class("figure-bar").children(
        Views(h, { value: view, onPick: (picked) => Message.PickedView({ view: picked }) }),
        view === "demo" &&
          Button(h, {
            small: true,
            look: isPlaying ? "outline" : "solid",
            icon: isPlaying ? "stop" : "play",
            onPress: isPlaying ? Message.ClickedStop() : Message.ClickedPlay()
          }).children(isPlaying ? "Stop" : "Play")
      ),
      view === "code"
        ? Program(h, { key: "code", props: h.props })
        : h.div
            .key("demo")
            .class("follow-demo canvas-scope")
            .children(
              h.div
                .class("follow-picture")
                .children(
                  Option.getOrNull(
                    Option.map(whole.file, ({ href }) =>
                      isPlaying
                        ? Develop(h, { href, share }).key("making")
                        : h.img
                            .key("made")
                            .attrs({ src: href, alt: "The picture that the run made", width: "512", height: "512" })
                    )
                  )
                ),
              Lanes(h, heard),
              h.p.class("honest").children("The times are made up: a fake ComfyUI answers.")
            )
    )
  }
})

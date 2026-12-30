/** The time of a run: what each ComfyUI did in it, and a head to put at any moment. */
import { Array, Option, Predicate, String } from "effect"
import { Slider } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import type { Block, Lane, Outage } from "./works.ts"

/** The seconds, above the tracks. */
export const Scale = <M>(h: Html.H<M>, all: number) =>
  h.span
    .class("program-scale")
    .attr("aria-hidden", "true")
    .children(
      Array.map(Array.range(0, Math.floor(all / 1000)), (second) =>
        h.span
          .key(`${second}`)
          .style({ "--at": `${(second * 1000) / all}` })
          .children(second === 0 ? "0" : `${second} s`)
      )
    )

/** One server alone is the ComfyUI. Of several, each has the name of its machine, or its port. */
const nameOf = (server: string, count: number): string =>
  count === 1 ? "ComfyUI" : String.replace(String.replace(server, /^127\.0\.0\.1/, ""), /^(.+):\d+$/, "$1")

/** How much of a block is before the first outage in it, from 0 to 1: there is room for its name. */
const freeIn = ({ from, to }: Block, outages: ReadonlyArray<Outage>): number =>
  Option.match(
    Array.findFirst(outages, (each) => each.to > from && each.from < to),
    { onNone: () => 1, onSome: (first) => Math.max(0, first.from - from) / (to - from) }
  )

const LaneOf = <M>(h: Html.H<M>, { blocks, outages, server }: Lane, all: number) =>
  h.span
    .key(server)
    .class("lane")
    .children(
      Array.map(outages, ({ from, restarts, to }) =>
        h.span
          .key(`out-${from}`)
          .class("lane-outage")
          .style({ "--at": `${from / all}`, "--long": `${(to - from) / all}` })
          .children(h.span(restarts === true ? "starts again" : "out of reach"))
      ),
      Array.map(blocks, (block) => {
        const { from, name, prompt, to, type } = block
        return h.span
          .key(`${prompt}-${from}`)
          .class("lane-block")
          .attr("data-wire", type)
          .style({ "--at": `${from / all}`, "--long": `${(to - from) / all}`, "--free": `${freeIn(block, outages)}` })
          .children(h.span.children(h.span(name)))
      })
    )

export const Head = <M>(
  h: Html.H<M>,
  options: {
    /** From 0 to 1. */
    readonly at: number
    readonly seconds: number
    /** What happened last at that moment. */
    readonly words: string
    readonly lanes: ReadonlyArray<Lane>
    /** How long the run is. */
    readonly all: number
    readonly isRunning: boolean
    readonly onMove: (at: number) => M
  }
) =>
  Slider(h, {
    key: "time",
    props: { value: options.at, min: 0, max: 1, step: 0.005, largeStep: 0.05, disabled: options.isRunning },
    onEmit: {
      Moved: ({ value }) => (Predicate.isNumber(value) ? options.onMove(value) : undefined),
      Committed: () => undefined
    },
    view: (slider) =>
      slider.root(h.div.class("program-time", options.lanes.length > 0 && "has-lanes")).children(
        h.span
          .class("lane-names")
          .attr("aria-hidden", "true")
          .children(
            Array.map(options.lanes, ({ server }) => h.span.key(server).children(nameOf(server, options.lanes.length)))
          ),
        slider.control(h.div.class("program-control")).children(
          slider.track(h.div.class("program-track")).children(
            h.span
              .class("lanes")
              .attr("aria-hidden", "true")
              .children(Array.map(options.lanes, (lane) => LaneOf(h, lane, options.all))),
            slider.thumb({
              element: h.div.class("program-head"),
              input: h.input.attrs({ "aria-label": "Where the run is", "aria-valuetext": options.words })
            })
          )
        ),
        h.span
          .class("program-clock")
          .attrs({ "aria-hidden": "true", "data-tip": "Made-up time: a fake ComfyUI answers here" })
          .children(`${options.seconds.toFixed(1)} s`)
      )
  })

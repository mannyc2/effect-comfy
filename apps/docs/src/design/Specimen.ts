/** A component of the kit at work: its code, whose values can be changed, what the code makes, and its states. */
import { Array, Option, pipe, Predicate, Record, Schema } from "effect"
import { Component, Mount } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Box } from "../data/Doc.ts"
import { Button } from "../ui/Button.ts"
import { Heading } from "../ui/Heading.ts"
import { type Demo, DemoMessage, idOf, type Live } from "./demo.ts"
import { Keys } from "./Keys.ts"
import { read, Settings, writtenAs } from "./knobs.ts"
import { MeasureContent } from "./measure.ts"
import { Panel } from "./Panel.ts"
import { Picture } from "./Picture.ts"
import { demos, names } from "./registry.ts"
import { said } from "./said.ts"

const PlateRef = Html.ref("Plate", "div")

const Sent = Schema.Struct({ words: Schema.String, times: Schema.Int })
const Model = Schema.Struct({
  settings: Settings,
  /** The last message of the component, and how often it came in a row. */
  sent: Schema.NullOr(Sent),
  /** Where the component is on its plate. */
  box: Schema.NullOr(Box)
})

const again = (before: typeof Sent.Type | null, words: string): typeof Sent.Type => ({
  words,
  times: before?.words === words ? before.times + 1 : 1
})

/** How large it is, as lines beside it, measured from the thing itself. */
const Redlines = (h: Html.H<DemoMessage>, { height, width, x, y }: Box) =>
  h.div
    .class("redlines")
    .attr("aria-hidden", "true")
    .style({ "--x": `${x}px`, "--y": `${y}px`, "--w": `${width}px`, "--h": `${height}px` })
    .children(
      h.span.class("redline is-width").children(h.span(`${Math.round(width)}`)),
      h.span.class("redline is-height").children(h.span(`${Math.round(height)}`))
    )

/** The widest that the page is, and the space between two pictures, in rem. */
const page = 66.8
const between = 0.75

/** So many beside each other that each has its room, and every row is full or nearly. */
const columnsFor = (count: number, room: number): number => {
  const most = Math.floor((page + between) / (room + between))
  return Math.ceil(count / Math.ceil(count / most))
}

const States = (h: Html.H<DemoMessage>, { isWide = false, room = isWide ? 17 : 8.5, states = [], ...demo }: Demo) =>
  states.length > 0 &&
  h.ul
    .class("specimen-states", isWide && "is-wide")
    .style({ "--columns": `${columnsFor(states.length, room)}`, "--least": `${room}rem` })
    .children(
      Array.map(states, ({ isOnCanvas = demo.isOnCanvas === true, name }, index) =>
        h.li
          .key(name)
          .class("state")
          .children(
            h.div
              .class("state-plate", isOnCanvas && "canvas-scope")
              .children(Picture(h, { key: name, props: { demo: idOf(demo), state: index } })),
            h.p.class("state-name").children(name)
          )
      )
    )

const Options = (h: Html.H<DemoMessage>, { props }: Demo) =>
  h.dl
    .class("specimen-options")
    .children(
      Array.flatMap(Record.toEntries(props), ([name, words]) => [
        h.dt.key(name).children(h.code(name)),
        h.dd.key(`${name} words`).children(...said(h, words, names))
      ])
    )

const Presses = (h: Html.H<DemoMessage>, { keys = [] }: Demo) =>
  keys.length > 0 &&
  h.dl
    .class("specimen-options is-keys")
    .children(
      Array.flatMap(keys, ([pressed, does]) => [
        h.dt.key(Array.join(pressed, " ")).children(Keys(h, pressed)),
        h.dd.key(does).children(...said(h, does, names))
      ])
    )

export const Specimen = Html.component({
  name: "Specimen",
  props: Schema.Struct({ demo: Schema.String }),
  model: Model,
  message: DemoMessage
}).make({
  init: () => ({ settings: {}, sent: null, box: null }),
  update: {
    Turned: ($, { name, sent, value }) =>
      $.evolve({
        settings: Record.set($.model.settings, name, value),
        sent: sent === undefined ? $.model.sent : again($.model.sent, sent)
      }),
    Sent: ($, { words }) => $.evolve({ sent: again($.model.sent, words) }),
    Measured: ($, { box }) => $.evolve({ box }),
    // What was pressed is gone, and the focus goes to what it changed.
    ClickedReset: ($) =>
      $.evolve({ settings: {}, sent: null }).run(
        HtmlCommand.focus(PlateRef, () => Component.noop, { preventScroll: true })
      )
  },
  view: (h, { box, sent, settings }) =>
    Option.match(Record.get(demos, h.props.demo), {
      onNone: () => h.div,
      onSome: (demo) => {
        const live: Live = {
          key: "live",
          get: (knob) => read(settings, knob),
          take: (knob, message) => (value) =>
            knob.is(value)
              ? DemoMessage.Turned({ name: knob.name, value, sent: `${message} ${writtenAs(knob, value)}` })
              : DemoMessage.Sent({ words: message }),
          say: (words) => DemoMessage.Sent({ words })
        }
        const id = idOf(demo)
        const isChanged = pipe(
          demo.code.parts,
          Array.some((part) => !Predicate.isString(part) && read(settings, part) !== part.value)
        )
        return h.section
          .class("specimen", demo.isWide === true && "is-wide")
          .attrs({ id, "data-part": id, "aria-label": demo.name })
          .children(
            h.header
              .class("specimen-head")
              .children(Heading(h, { level: 3, id, words: demo.name }), h.p.children(...said(h, demo.says, names))),
            h.div.class("specimen-bench").children(
              Panel(h, demo.code, settings),
              h.div
                .ref(PlateRef)
                .class("plate", demo.isOnCanvas === true && "canvas-scope")
                .attrs({ tabindex: "-1", role: "group", "aria-label": `${demo.name}, as the code makes it` })
                .children(
                  h.div
                    .class("plate-stage")
                    .onMount(MeasureContent().pipe(Mount.map((next) => DemoMessage.Measured({ box: next }))))
                    .children(demo.view(h, live)),
                  box !== null && box.width > 0 && Redlines(h, box),
                  h.div.class("plate-foot").children(
                    h.p
                      .class("plate-sent")
                      .attr("role", "status")
                      .children(
                        sent !== null &&
                          h.span
                            .key(`${sent.words} ${sent.times}`)
                            .children(h.code(sent.words), sent.times > 1 && ` ${sent.times} times`)
                      ),
                    isChanged &&
                      Button(h, { look: "quiet", small: true, icon: "undo", onPress: DemoMessage.ClickedReset() })
                        .class("plate-reset")
                        .children("Start over")
                  )
                )
            ),
            States(h, demo),
            h.div.class("specimen-facts").children(Options(h, demo), Presses(h, demo))
          )
      }
    })
})

/**
 * One program on three servers. A lane of time for each shows what it does, so
 * where a prompt goes, and why, can be seen: to the one with the fewest, or to
 * the one that has its model. Any server's cable can be pulled. Until someone
 * runs it, it shows the runs of the site's build.
 */
import { Array, Option, Schema } from "effect"
import { DiagramView } from "effect-diagram/ui"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Code } from "../../data/Doc.ts"
import { Moving, slides } from "../../diagram/Moving.ts"
import { Button } from "../../ui/Button.ts"
import { Sample } from "../../ui/Sample.ts"
import { Ways } from "../../ui/Ways.ts"
import { type Moment, sceneOf } from "./draw.ts"
import { type Box, type Form, forms, headOf } from "./forms.ts"
import { machines, orders } from "./order.ts"
import { Record } from "./Record.ts"
import { MovePoolCable, poolLayer, RunPool } from "./RunPool.ts"
import { Router, Seen } from "./Seen.ts"
import { isDone, lastOf, loadsIn, lostIn, memoryOf, type Story, storyOf, underWay } from "./story.ts"

const Message = UiSchema.TaggedEnum({
  ClickedRun: {},
  Saw: { seen: Seen },
  Ticked: { delta: Schema.Finite },
  ChoseRouter: { router: Schema.String },
  ClickedCable: { server: Schema.Int },
  Measured: { isNarrow: Schema.Boolean },
  AskedForLess: { isStill: Schema.Boolean }
})

const ways: ReadonlyArray<{ readonly value: Router; readonly label: string }> = [
  { value: "load", label: "The server with the fewest prompts" },
  { value: "model", label: "The server that has its model" }
]
const isRouter = Schema.is(Router)

/** How long what came last stays on its way. */
const settles = 700

const label = "What each server did, and when"

const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`

const resultOf = (story: Story): string => {
  const lost = lostIn(story)
  return `${seconds(lastOf(story))}, with ${loadsIn(story)} model loads${lost > 0 ? ` and a server lost for ${seconds(lost)}` : ""}`
}

const share = (each: number, of: number): string => `${((each / of) * 100).toFixed(3)}%`

/** Where a box of the drawing is on the page, which shows the drawing at any size. */
const over = (form: Form, { height, width, x, y }: Box) => {
  const all = forms[form]

  return {
    left: share(x, all.width),
    top: share(y, all.height),
    width: share(width, all.width),
    height: share(height, all.height)
  }
}

/** The servers that can't be reached, as a sentence names them. */
const lostNames = (cables: ReadonlyArray<boolean>): ReadonlyArray<string> =>
  Array.getSomes(
    Array.map(machines, ({ name }, server) =>
      Option.contains(Array.get(cables, server), false) ? Option.some(name) : Option.none()
    )
  )

const statusOf = (story: Story, cables: ReadonlyArray<boolean>, isRunning: boolean): string => {
  const lost = lostNames(cables)
  const names = Array.join(lost, " and ")
  if (!isRunning) {
    return ""
  }
  if (lost.length === 0) {
    return "Pull a cable while it runs."
  }
  const waiting = underWay(story).length
  const isStuck = Array.every(story.asked, (asked) => Option.isSome(asked)) && waiting <= 2 * lost.length
  return isStuck
    ? `${Option.getOrElse(Array.get(["No picture is", "One picture is", "Two pictures are"], waiting), () => `${waiting} pictures are`)} left with ${names}. Plug it back in to get ${waiting === 1 ? "it" : "them"}.`
    : `New prompts keep away from ${names}. What it had already, it goes on with.`
}

export const PoolNoDeps = Html.component({
  name: "Pool",
  props: Schema.Struct({ runs: Record, codes: Schema.Struct({ load: Code, model: Code }) }),
  model: Schema.Struct({
    router: Router,
    /** The last run of each kind. */
    runs: Record,
    /** The run that is on, and how long it has been. */
    live: Schema.optional(Schema.Struct({ seen: Schema.Array(Seen), now: Schema.Finite })),
    cables: Schema.Array(Schema.Boolean),
    /** Changes with what is shown when nothing runs. */
    version: Schema.Int,
    /** The form that is seen, once that is known. */
    form: Schema.optional(Schema.Literals(["wide", "narrow"])),
    isStill: Schema.Boolean
  }),
  message: Message
}).make({
  init: ({ props }) => ({
    router: "load",
    runs: props.runs,
    cables: Array.map(machines, () => true),
    version: 0,
    isStill: false
  }),
  update: {
    ClickedRun: ($) =>
      $.evolve({ live: { seen: [], now: 0 } }).run(
        RunPool.make({ router: $.model.router }).pipe(Command.map((seen) => Message.Saw({ seen })))
      ),
    Saw: ($, { seen }) =>
      $.model.live === undefined
        ? $.model
        : $.evolve({ live: { seen: [...$.model.live.seen, seen], now: Math.max($.model.live.now, seen.at) } }),
    Ticked: ($, { delta }) => {
      const { live, router, runs, version } = $.model
      if (live === undefined || live.seen.length === 0) {
        return $.model
      }
      const story = storyOf(live.seen)
      const now = live.now + Math.min(delta, 100)
      return isDone(story) && now > lastOf(story) + settles
        ? $.evolve({ live: undefined, runs: { ...runs, [router]: live.seen }, version: version + 1 })
        : $.evolve({ live: { ...live, now } })
    },
    ChoseRouter: ($, { router }) =>
      isRouter(router)
        ? $.evolve({ router, live: undefined, version: $.model.version + 1 }).run(Command.interrupt(RunPool))
        : $.model,
    ClickedCable: ($, { server }) => {
      const isIn = !Option.getOrElse(Array.get($.model.cables, server), () => true)
      return $.evolve({
        cables: Array.map($.model.cables, (each, index) => (index === server ? isIn : each)),
        version: $.model.version + 1
      }).run(MovePoolCable.make({ server, isIn }).pipe(Command.asNoop))
    },
    Measured: ($, { isNarrow }) => $.evolve({ form: isNarrow ? "narrow" : "wide" }),
    AskedForLess: ($, { isStill }) => $.evolve({ isStill })
  },
  subscriptions: ({ model }) => [
    HtmlSubscription.onMediaQuery("(max-width: 56rem)", (isNarrow) => Message.Measured({ isNarrow })),
    HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (isStill) => Message.AskedForLess({ isStill })),
    model.live !== undefined && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, { cables, form: seenForm, isStill, live, router, runs, version }) => {
    const { codes } = h.props
    const story = storyOf(live?.seen ?? runs[router])
    const moment: Moment = {
      story,
      now: Option.map(Option.fromUndefinedOr(live), ({ now }) => now),
      cables,
      isStill
    }
    const isRunning = live !== undefined
    const got = Array.length(Array.getSomes(story.got))

    const Drawing = (form: Form) =>
      h.div
        .class("pool-stage", `is-${form}`)
        .key(form)
        .style({ "--shape": `${forms[form].width} / ${forms[form].height}` })
        .children(
          (isRunning && seenForm === form) || !isRunning
            ? isRunning
              ? h.div
                  .class("pool-drawing")
                  .key("live")
                  .children(DiagramView(h, sceneOf(form, moment), { label, scheme: "dark" }))
              : h.div
                  .class("pool-drawing")
                  .key("still")
                  .children(
                    Moving(h, {
                      key: form,
                      props: { scene: sceneOf(form, moment), version, between: slides, label, scheme: "dark" }
                    })
                  )
            : null,
          h.p
            .class("pool-program")
            .children(h.strong("Your program"), h.span.children(`${got} of ${orders.length} pictures`)),
          Array.map(machines, ({ name }, server) => {
            const isIn = Option.getOrElse(Array.get(cables, server), () => true)
            const memory = Option.flatMap(Array.get(story.lanes, server), (lane) => memoryOf(lane))
            return h.div
              .class("pool-head")
              .key(name)
              .style(over(form, headOf(forms[form], server)))
              .children(
                h.strong(name),
                h.span.class("pool-memory", !isIn && "is-lost").children(
                  isIn
                    ? Option.match(memory, {
                        onNone: () => "No model yet",
                        onSome: ({ isLoading, model }) => `${isLoading ? "Loads" : "Has"} ${model}`
                      })
                    : "Out of reach"
                ),
                h.button
                  .class("pool-cable")
                  .attrs({ type: "button", "aria-label": `${isIn ? "Pull the cable of" : "Plug in"} ${name}` })
                  .on("click", Message.ClickedCable({ server }))
                  .children(isIn ? "Pull cable" : "Plug in")
              )
          })
        )

    return h.div.class("pool").children(
      h.div.class("pool-top").children(
        h.div.class("pool-does").children(
          Ways(h, {
            key: "router",
            asks: "Where should a prompt go?",
            value: router,
            items: Array.map(ways, ({ label: name, value }) => ({
              value,
              label: name,
              note: resultOf(storyOf(runs[value]))
            })),
            onPick: (picked) => Message.ChoseRouter({ router: picked })
          }),
          h.div
            .class("pool-run")
            .children(
              Button(h, { look: isRunning ? "outline" : "solid", onPress: Message.ClickedRun() }).children(
                isRunning ? "Start over" : "Run it"
              ),
              h.p.attr("role", "status").children(statusOf(story, cables, isRunning))
            )
        ),
        Sample(h, { key: router, props: { code: codes[router] } })
      ),
      Drawing("wide"),
      Drawing("narrow"),
      h.p
        .class("honest")
        .children(
          "The three servers are pretend ones in this page, so the times are made up. Your program’s side is the real library."
        )
    )
  }
})

export const Pool = PoolNoDeps.pipe(Component.provide(poolLayer))

/**
 * A test that loses the connection at sixty moments of a run, for the library
 * and for a script without it. Each run that gives the picture adds its line
 * to the one that is shown. Until someone runs the tests, it shows how they
 * went when the site was built.
 */
import { Array, Option, Record, Schema, String } from "effect"
import { DiagramView } from "effect-diagram/ui"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { Line, Token } from "../../data/Doc.ts"
import { Moving } from "../../diagram/Moving.ts"
import { Button } from "../../ui/Button.ts"
import { CodeBlock, CodeToken, lineOf } from "../../ui/Code.ts"
import { Tabs } from "../../ui/Tabs.ts"
import { Ways } from "../../ui/Ways.ts"
import { type FormName, forms, Part, sceneOf, turns } from "./draw.ts"
import { Drawn } from "./Drawn.ts"
import { moments, whole } from "./plan.ts"
import { RowUnder } from "./RowUnder.ts"
import { RunCuts } from "./RunCuts.ts"
import { Tried, Tries, Way } from "./Tried.ts"

const Message = UiSchema.TaggedEnum({
  ClickedRun: {},
  Saw: { tried: Tried },
  Failed: { problem: Schema.String },
  PickedWay: { way: Schema.String },
  OpenedFile: { name: Schema.String },
  /** Someone looks at one of the runs, or no longer. */
  Pointed: { row: Schema.NullOr(Schema.Int) },
  Meant: { parts: Schema.Array(Part) }
})
const isWay = Schema.is(Way)

const ways: ReadonlyArray<readonly [way: Way, label: string]> = [
  ["library", "effect-comfy"],
  ["plain", "A script with fetch and a WebSocket"]
]

/** What names in the test are about in the drawing. */
const meanings: Record.ReadonlyRecord<string, ReadonlyArray<Part>> = {
  takes: ["loads", "reads", "saves"],
  progress: ["steps"],
  outputs: ["picture"],
  dropSockets: ["cut"],
  moment: ["cut"],
  cuts: ["cut"],
  cut: ["cut"],
  images: ["picture"]
}

const goodIn = (tries: ReadonlyArray<Tried>): number => Array.length(Array.filter(tries, ({ isDone }) => isDone))
const seconds = (milliseconds: number): string => (milliseconds / 1000).toFixed(1)

const cameOf = (way: Way, { cut, isDone }: Tried): string => {
  const when = `Cut off after ${seconds(cut)} seconds.`
  return way === "library"
    ? cut < whole
      ? `${when} It connects again, asks what it missed, and goes on.`
      : `${when} The picture was there by then.`
    : isDone
      ? `${when} The script had its picture by then.`
      : `${when} ComfyUI makes the picture, and the script waits for good.`
}

const resultOf = (tries: ReadonlyArray<Tried>): string => {
  const took = Array.reduce(tries, 0, (sum, each) => sum + each.took)
  const waiting = tries.length - goodIn(tries)
  const tail = waiting > 0 ? ` ${waiting} of them would wait for good.` : ""
  return `${tries.length} runs of ${seconds(whole)} seconds took ${seconds(took)} seconds.${tail}`
}

export const CutsNoDeps = Html.component({
  name: "Cuts",
  props: Schema.Struct({ drawn: Drawn }),
  model: Schema.Struct({
    way: Way,
    /** The last whole round of each. */
    tries: Tries,
    /** The round that is on. */
    live: Schema.optional(Schema.Array(Tried)),
    /** Why the last round didn't start. */
    problem: Schema.optional(Schema.String),
    file: Schema.String,
    row: Schema.NullOr(Schema.Int),
    meant: Schema.Array(Part),
    /** Changes with what is drawn when nothing runs. */
    version: Schema.Int
  }),
  message: Message,
  // The round ends when someone leaves the page or loads it again.
  restore: (model) => ({ ...model, live: undefined })
}).make({
  init: ({ props }) => ({
    way: "library",
    tries: props.drawn.tries,
    file: "paint.test.ts",
    row: null,
    meant: [],
    version: 0
  }),
  update: {
    ClickedRun: ($) =>
      $.evolve({ live: [], problem: undefined, row: null }).run(
        RunCuts.make({ way: $.model.way }).pipe(
          Command.match({
            onSuccess: (tried) => Message.Saw({ tried }),
            onFailure: ({ message: problem }) => Message.Failed({ problem })
          })
        )
      ),
    Failed: ($, { problem }) => $.evolve({ live: undefined, problem, version: $.model.version + 1 }),
    Saw: ($, { tried }) => {
      const { live, tries, version, way } = $.model
      if (live === undefined) {
        return $.model
      }
      const all = [...live, tried]
      return all.length === moments.length
        ? $.evolve({ live: undefined, tries: { ...tries, [way]: all }, version: version + 1 })
        : $.evolve({ live: all })
    },
    PickedWay: ($, { way }) =>
      isWay(way)
        ? $.evolve({ way, live: undefined, problem: undefined, row: null, version: $.model.version + 1 }).run(
            Command.interrupt(RunCuts)
          )
        : $.model,
    OpenedFile: ($, { name }) => $.evolve({ file: name }),
    Pointed: ($, { row }) => ($.model.live === undefined ? $.evolve({ row, version: $.model.version + 1 }) : $.model),
    Meant: ($, { parts }) => $.evolve({ meant: parts, version: $.model.version + 1 })
  },
  view: (h, { file, live, meant, problem, row, tries: kept, version, way }) => {
    const { programs, test } = h.props.drawn
    const isRunning = live !== undefined
    const tries = live ?? kept[way]
    const shown = { tries, row: row ?? undefined, lit: meant }
    // The run that is meant: the one that someone points at, or else the one that is on.
    const pointed = Array.get(tries, row ?? (isRunning ? tries.length - 1 : -1))
    const label = `Sixty runs, each cut off a little later than the one before. ${goodIn(tries)} of them gave the picture.`

    const Drawing = (name: FormName) => {
      const form = forms[name]
      const share = (each: number): string => `${((each / form.height) * 100).toFixed(3)}%`
      return h.div
        .class("cuts-stage", `is-${name}`)
        .key(name)
        .style({ "--shape": `${form.width} / ${form.height}` })
        .children(
          isRunning
            ? h.div
                .class("cuts-drawing")
                .key("live")
                .children(DiagramView(h, sceneOf(name, shown), { label, scheme: "auto" }))
            : h.div
                .class("cuts-drawing")
                .key("still")
                .children(
                  Moving(h, { key: name, props: { scene: sceneOf(name, shown), version, between: turns, label } })
                ),
          h.div
            .class("cuts-rows")
            .style({ top: share(form.rows.y), height: share(form.rows.each * moments.length) })
            .onMount(
              RowUnder({ rows: moments.length }).pipe(Mount.map(({ row: under }) => Message.Pointed({ row: under })))
            )
            .children(
              h.input
                .attrs({
                  type: "range",
                  min: "0",
                  max: `${moments.length - 1}`,
                  "aria-label": "Look at one run",
                  "aria-valuetext": Option.match(pointed, {
                    onNone: () => "None yet",
                    onSome: (each) => cameOf(way, each)
                  })
                })
                .value(`${row ?? 0}`)
                .on("input", ({ value }) => Message.Pointed({ row: Number(value) }))
            )
        )
    }

    /** The name of the test, as the runner has it for the run that is meant. */
    const Named = (token: Token) =>
      Option.match(
        Option.filter(pointed, () => String.includes(token.text, "%s")),
        {
          onNone: () => CodeToken(h, token),
          onSome: ({ cut }) => {
            const [before, after = ""] = String.split(token.text, "%s")
            return h.span.class("s").children(before, h.mark.class("cuts-moment").children(`${cut} millis`), after)
          }
        }
      )
    const Test = (line: Line) =>
      lineOf(h, line).children(
        Array.map(line, (token) =>
          Option.match(Record.get(meanings, token.text), {
            onNone: () => Named(token),
            onSome: (parts) =>
              h.span
                .class("cuts-name", meant === parts && "is-meant")
                .on("pointerenter", Message.Meant({ parts }))
                .on("pointerleave", Message.Meant({ parts: [] }))
                .children(token.text)
          })
        )
      )

    return h.div.class("cuts").children(
      h.div.class("cuts-code").children(
        Tabs(h, {
          key: "files",
          name: "Files",
          look: "box",
          value: file,
          tabs: [
            {
              value: "paint.test.ts",
              name: "paint.test.ts",
              body: h.pre.class("code").children(h.code.children(Array.map(test.lines, (line) => Test(line))))
            },
            { value: "paint.ts", name: "paint.ts", body: CodeBlock(h, programs[way]) }
          ],
          onPick: (name) => Message.OpenedFile({ name })
        })
      ),
      h.div.class("cuts-does").children(
        Ways(h, {
          key: "way",
          asks: "Who asks for the picture?",
          value: way,
          items: Array.map(ways, ([value, name]) => ({
            value,
            label: name,
            note: `${goodIn(kept[value])} of ${moments.length} runs give the picture`
          })),
          onPick: (picked) => Message.PickedWay({ way: picked })
        }),
        Drawing("wide"),
        Drawing("narrow"),
        h.div
          .class("cuts-run")
          .children(
            Button(h, { look: isRunning ? "outline" : "solid", onPress: Message.ClickedRun() }).children(
              isRunning ? "Start over" : "Run the tests"
            ),
            h.p
              .attr("role", "status")
              .children(
                isRunning
                  ? `Run ${Math.min(tries.length + 1, moments.length)} of ${moments.length}`
                  : row !== null && Option.isSome(pointed)
                    ? cameOf(way, pointed.value)
                    : (problem ?? resultOf(tries))
              )
          ),
        h.p
          .class("honest")
          .children(
            "These checks run in your browser, without Vitest. The ComfyUI is a fake one, and its times are made up."
          )
      )
    )
  }
})

export const Cuts = CutsNoDeps.pipe(Component.provide(RunCuts.layer))

/**
 * A program, and with each of its lines what the line printed and when. It
 * runs in the page, with the real library, against a ComfyUI that the page
 * plays, and with other values if a reader puts some in the code. Until
 * someone runs it, it shows the run of the site's build.
 */
import { Array, HashMap, Option, Record, Schema } from "effect"
import { Command, Component, type Renderer, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import type { Line } from "../data/Doc.ts"
import { FrameOf } from "../viewer/Camera.ts"
import { Button } from "../ui/Button.ts"
import { CodeBlock } from "../ui/Code.ts"
import { CopyText } from "../ui/CopyText.ts"
import { Icon } from "../ui/Icon.ts"
import { keyOf } from "./forPage.ts"
import { Graph, Look, whole } from "./Graph.ts"
import { KeepInSight } from "./KeepInSight.ts"
import { linesOn, nodeOn } from "./links.ts"
import { Beside, Output, Program as ProgramOf, type Setting } from "./Output.ts"
import { PressInPage, RunProgram } from "./Programs.ts"
import { FieldRef, Picture, Row, ValueRef } from "./Row.ts"
import { flat, lastOf, type Printed, type Saved, sourceWith, stretchesOf, telling, type Values } from "./rows.ts"
import { hasShell, Shell } from "./Shell.ts"
import { Talk } from "./Talk.ts"
import { talkOf } from "./talking.ts"
import { Head, Scale } from "./Time.ts"
import { shownAt } from "./turns.ts"
import { WebPage, wordsIn } from "./WebPage.ts"
import { atWork, lanesOf } from "./works.ts"

const ValueOf = Schema.Union([Schema.String, Schema.Finite])
const CodeRef = Html.ref("ProgramCode", "pre")

/** What had the focus is gone, and this is in its place. */
const focus = <N extends HTMLElement>(ref: Renderer.Ref<N>) =>
  HtmlCommand.focus(ref, () => Component.noop, { preventScroll: true })

const Message = UiSchema.TaggedEnum({
  ClickedRun: {},
  ClickedStop: {},
  ClickedCopy: {},
  /** Someone looks into one of the files beside it, or back into its own. */
  PickedFile: { name: Schema.NullOr(Schema.String) },
  Heard: { output: Output },
  Ticked: { delta: Schema.Finite },
  /** Someone went back to a moment of the run, from 0 to 1. */
  Pointed: { at: Schema.Finite },
  /** A value in the code, by its line's key and its column. */
  OpenedValue: { key: Schema.String },
  TypedValue: { key: Schema.String, value: ValueOf },
  ClosedValue: {},
  /** Someone wants the value that was there before they typed. */
  CancelledValue: {},
  TypedArgs: { args: Schema.String },
  /** A button of its web page. */
  PressedInPage: { button: Schema.String },
  ClickedReset: {},
  Unfolded: { from: Schema.Int },
  /** At a line that makes a node, or at the node. */
  PointedNode: { node: Schema.String },
  LeftNode: {},
  PickedNode: { node: Schema.String },
  MovedCamera: { frame: FrameOf },
  LeftGraph: {}
})

const isPrinted = Output.guards.Printed
const isShown = Output.guards.Shown
const isSaved = Output.guards.Saved

const lasts = (outputs: ReadonlyArray<Output>): number =>
  Array.match(outputs, { onEmpty: () => 0, onNonEmpty: (all) => Array.lastNonEmpty(all).at })
const ofLine = <A extends Printed | Saved>(outputs: ReadonlyArray<A>, index: number): ReadonlyArray<A> =>
  Array.filter(outputs, ({ line }) => line === index)

export const Program = Html.component({
  name: "Program",
  props: Schema.Struct({
    ...ProgramOf.fields,
    /** Which line each is, when another version of the file can come in its place: the same line has the same key. */
    rows: Schema.optional(Schema.Array(Schema.Int)),
    /** The lines that are new in this version. */
    lit: Schema.optional(Schema.Array(Schema.Int)),
    /** The lines that the words beside it name, to be seen first. */
    named: Schema.optional(Schema.Array(Schema.Int)),
    /** The lines that the words beside it are about right now. */
    meant: Schema.optional(Schema.Array(Schema.Int)),
    /** Whether to fold away the lines that aren't new. */
    folds: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({
    /** The run that someone started, and which version of the program it is of. */
    run: Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        outputs: Schema.Array(Output),
        isRunning: Schema.Boolean,
        /** How long it has been going. */
        now: Schema.Finite
      })
    ),
    /** The moment of a run that someone went back to, from 0 to 1. */
    moment: Schema.NullOr(Schema.Struct({ id: Schema.String, at: Schema.Finite })),
    /** What someone put in the place of values, each by its line's key and its column. */
    values: Schema.Record(Schema.String, ValueOf),
    /** The value that they are at, and what they had put there earlier. */
    open: Schema.NullOr(Schema.Struct({ key: Schema.String, before: Schema.NullOr(ValueOf) })),
    args: Schema.NullOr(Schema.String),
    unfolded: Schema.Array(Schema.Int),
    /** The file that someone opened of a version of the program, which is its own if it has no name. */
    file: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) })),
    /** The node that someone points at, here or in the code, and what of the graph they look at. */
    pointed: Schema.NullOr(Schema.String),
    look: Look
  }),
  message: Message
}).make({
  init: () => ({
    run: null,
    moment: null,
    values: {},
    open: null,
    args: null,
    unfolded: [],
    file: null,
    pointed: null,
    look: whole
  }),
  update: {
    ClickedRun: ($) => {
      const { args, open, values } = $.model
      const step = $.evolve({ ...started($.props), file: { id: $.props.id, name: null } }).run(
        RunProgram.make({ id: $.props.id, values: ownValues($.props, values), args: args ?? undefined }).pipe(
          Command.map((output) => Message.Heard({ output }))
        )
      )
      return open === null ? step : step.run(focus(ValueRef.at(open.key)))
    },
    PressedInPage: ($, { button }) => {
      const { args, run, values } = $.model
      const { id } = $.props
      return run?.id === id && run.isRunning
        ? $.run(PressInPage.make({ id, button }).pipe(Command.asNoop))
        : $.evolve(started($.props)).run(
            RunProgram.make({
              id,
              values: ownValues($.props, values),
              args: args ?? undefined,
              pressed: button
            }).pipe(Command.map((output) => Message.Heard({ output })))
          )
    },
    ClickedStop: ($) =>
      $.evolve({ run: $.model.run && { ...$.model.run, isRunning: false } }).run(Command.interrupt(RunProgram)),
    ClickedCopy: ($) => {
      const { code, settings } = $.props
      const other = Option.filter(fileOf($.props, $.model.file), (each) => Beside.guards.Code(each))
      const text = Option.match(other, {
        onNone: () => sourceWith(code, settings, ownValues($.props, $.model.values)),
        onSome: (each) => each.code.source
      })
      return $.run(CopyText.make({ text }).pipe(Command.asNoop))
    },
    Heard: ($, { output }) =>
      $.model.run === null
        ? $.model
        : $.evolve({
            run: {
              ...$.model.run,
              outputs: [...$.model.run.outputs, output],
              now: output.at,
              isRunning: !Output.guards.Ended(output)
            }
          }),
    Ticked: ($, { delta }) =>
      $.model.run !== null && Array.isReadonlyArrayNonEmpty($.model.run.outputs)
        ? $.evolve({ run: { ...$.model.run, now: $.model.run.now + Math.min(delta, 100) } })
        : $.model,
    Pointed: ($, { at }) => $.evolve({ moment: { id: $.props.id, at } }),
    OpenedValue: ($, { key }) =>
      $.evolve({ open: { key, before: Option.getOrNull(Record.get($.model.values, key)) } }).run(
        focus(FieldRef.at(key)),
        HtmlCommand.select(FieldRef.at(key), () => Component.noop)
      ),
    ClosedValue: ($) => $.evolve({ open: null }),
    CancelledValue: ($) => {
      const { open, values } = $.model
      return open === null
        ? $.model
        : $.evolve({
            open: null,
            values: open.before === null ? Record.remove(values, open.key) : Record.set(values, open.key, open.before)
          }).run(focus(ValueRef.at(open.key)))
    },
    TypedValue: ($, { key, value }) => $.evolve({ values: Record.set($.model.values, key, value) }),
    // Someone who types into a web page has it as it is now.
    TypedArgs: ($, { args }) => $.evolve({ args, moment: null }),
    ClickedReset: ($) => $.evolve({ values: {}, args: null, run: null, moment: null }),
    PickedFile: ($, { name }) => $.evolve({ file: { id: $.props.id, name } }),
    Unfolded: ($, { from }) => $.evolve({ unfolded: [...$.model.unfolded, from] }).run(focus(CodeRef)),
    PointedNode: ($, { node }) => $.evolve({ pointed: node }),
    LeftNode: ($) => $.evolve({ pointed: null }),
    PickedNode: ($, { node }) =>
      $.evolve({ pointed: null, look: $.model.look.node === node ? whole : { node, moved: null } }),
    MovedCamera: ($, { frame }) => $.evolve({ look: { ...$.model.look, moved: frame } }),
    LeftGraph: ($) => $.evolve({ look: whole })
  },
  subscriptions: ({ model }) => [
    model.run?.isRunning === true && HtmlSubscription.onAnimationFrame((delta) => Message.Ticked({ delta }))
  ],
  view: (h, model) => {
    const { args, look, moment, open, pointed, run, unfolded, values } = model
    const {
      code,
      file,
      files = [],
      folds = false,
      graph,
      id,
      lit = [],
      meant = [],
      named = [],
      outputs: recorded,
      page,
      rows,
      settings,
      talk
    } = h.props
    const other = fileOf(h.props, model.file)
    const own = run?.id === id ? run : null
    const isRunning = own?.isRunning === true
    const outputs = own?.outputs ?? recorded
    // The end of the run isn't the end of the picture, so that the last words have room.
    const all = Math.max(lasts(recorded), lasts(outputs), own?.now ?? 0, 1) * 1.02
    const isWithin = isRunning || moment?.id === id
    const at = moment?.id === id ? moment.at * all : isRunning ? (own?.now ?? 0) : all
    const until = Array.filter(outputs, (each) => each.at <= at)
    // A lane has its place from the start on, so that nothing moves when it gets its first block.
    const lanes = lanesOf(outputs.length > 1 ? outputs : recorded, outputs.length > 1 ? at : 0)
    const shown = Option.getOrUndefined(shownAt(outputs, at))
    const printed = Array.filter(until, isPrinted)
    const saved = Array.filter(until, isSaved)
    const before = isWithin
      ? { printed: Array.filter(recorded, isPrinted), saved: Array.filter(recorded, isSaved) }
      : { printed: [], saved: [] }
    const pictures = Array.filter(lastOf(saved), ({ href }) => href !== undefined)
    // Until the page has come, it is as it was at first.
    const seen = Array.findLast(until, isShown)
    const looks = Option.getOrElse(
      Option.map(
        Option.orElse(seen, () => Array.findFirst(recorded, isShown)),
        (each) => each.page
      ),
      () => []
    )
    const shell = {
      file,
      args: page === undefined ? (args ?? h.props.args) : undefined,
      caller: h.props.caller,
      printed: Array.filter(printed, ({ line }) => line === undefined),
      onType: (typed: string) => Message.TypedArgs({ args: typed }),
      onRun: Message.ClickedRun()
    }
    const current = Option.flatMapNullishOr(isWithin ? Array.last(printed) : Option.none(), ({ line }) => line)
    const isChanged = Record.size(ownValues(h.props, values)) > 0 || (args !== null && args !== h.props.args)
    const places = HashMap.fromIterable(Array.map(settings, (each) => [keyOf(each.line, each.column), each] as const))
    const links = graph?.lines ?? []
    const picked = look.node === null ? [] : linesOn(links, look.node)
    const linked = pointed === null ? picked : linesOn(links, pointed)
    // The lines that matter most right now, for them to be seen.
    const wanted =
      meant.length > 0
        ? meant
        : picked.length > 0
          ? picked
          : Option.match(current, { onNone: () => telling(code.source, lit), onSome: (line) => [line] })
    const stretches =
      folds && lit.length > 0
        ? stretchesOf(code.lines.length, lit, unfolded)
        : [{ from: 0, to: code.lines.length - 1, isFolded: false }]

    const valueAt = (index: number, column: number) =>
      Option.map(HashMap.get(places, keyOf(index, column)), (setting) => {
        const key = `${rowKey(rows, index)}:${column}`
        return {
          key,
          setting,
          now: Option.getOrElse(Record.get(values, key), () => setting.value),
          isOpen: open?.key === key,
          onOpen: Message.OpenedValue({ key }),
          onClose: Message.ClosedValue(),
          onCancel: Message.CancelledValue(),
          onRun: Message.ClickedRun(),
          onType: (value: Setting["value"]) => Message.TypedValue({ key, value })
        }
      })
    const rowAt = (line: Line, index: number) =>
      Row(h, {
        key: rowKey(rows, index),
        index,
        line,
        is: {
          lit: Array.contains(lit, index),
          meant: Array.contains(meant, index),
          now: Option.contains(current, index),
          linked: Array.contains(linked, index)
        },
        wire: Option.getOrUndefined(
          Option.flatMap(nodeOn(links, index), (node) =>
            Option.map(
              Array.findFirst(graph?.level.nodes ?? [], (each) => each.id === node),
              ({ type }) => type
            )
          )
        ),
        onPoint: Option.getOrUndefined(Option.map(nodeOn(links, index), (node) => Message.PointedNode({ node }))),
        onLeave: Message.LeftNode(),
        done: { printed: ofLine(printed, index), saved: lastOf(ofLine(saved, index)) },
        before: { printed: ofLine(before.printed, index), saved: lastOf(ofLine(before.saved, index)) },
        all,
        valueAt: (column) => valueAt(index, column)
      })

    return h.figure
      .class(
        "program",
        isRunning && "is-running",
        // What it did before someone changed it isn't what it does now.
        isChanged && own === null && "is-stale",
        folds && "is-folded"
      )
      .style({ "--lanes": `${lanes.length}` })
      .children(
        h.div.class("program-body").children(
          h.figcaption.class("program-top").children(
            h.span.class("program-file").children(
              h.span.class("program-files").children(
                FileName(h, { name: file, isOpen: Option.isNone(other), onPick: Message.PickedFile({ name: null }) }),
                Array.map(files, (each) => {
                  const { name } = each
                  return FileName(h, {
                    name,
                    note: Beside.guards.Code(each) && each.isRunning === true ? "running" : undefined,
                    isOpen: Option.exists(other, (one) => one.name === name),
                    onPick: Message.PickedFile({ name })
                  })
                })
              ),
              isChanged &&
                !isRunning &&
                Button(h, { small: true, look: "quiet", onPress: Message.ClickedReset() }).children(
                  Icon(h, "undo"),
                  "Undo changes"
                ),
              h.button
                .class("program-copy")
                .attrs({ type: "button", "aria-label": h.isRunning(CopyText) ? "Copied" : "Copy the code" })
                .on("click", Message.ClickedCopy())
                .children(Icon(h, h.isRunning(CopyText) ? "check" : "copy")),
              isRunning
                ? Button(h, { small: true, look: "outline", onPress: Message.ClickedStop() }).children(
                    Icon(h, "stop"),
                    "Stop"
                  )
                : Button(h, { small: true, onPress: Message.ClickedRun() }).children(Icon(h, "play"), "Run it")
            ),
            Scale(h, all)
          ),
          Option.match(other, {
            onSome: (each) => [
              h.div
                .key(`file-${each.name}`)
                .class("program-other")
                .children(
                  Beside.match(each, {
                    Code: (beside) => CodeBlock(h, beside.code),
                    Picture: ({ href }) => h.img.attrs({ src: href, alt: "", width: "512", height: "512" })
                  })
                )
            ],
            onNone: () => [
              h.pre
                .ref(CodeRef)
                .class("code program-code")
                .attr("tabindex", "0")
                .onMount(
                  KeepInSight({
                    rows: Array.map(wanted, (line) => `${line}`),
                    named: Array.map(named, (line) => `${line}`)
                  })
                )
                .children(
                  h.code.children(
                    Array.map(stretches, ({ from, isFolded, to }) =>
                      isFolded
                        ? h.button
                            .key(`fold-${from}`)
                            .class("program-fold")
                            .attr("type", "button")
                            .on("click", Message.Unfolded({ from }))
                            .children(`${to - from + 1} lines as before`)
                        : h.span
                            .key(`from-${from}`)
                            .class("program-stretch")
                            .children(
                              Array.map(Array.take(Array.drop(code.lines, from), to - from + 1), (line, index) =>
                                rowAt(line, from + index)
                              )
                            )
                    )
                  )
                ),
              graph !== undefined &&
                Graph(h, {
                  graph,
                  look,
                  pointed,
                  turn: shown?.turn,
                  picture: shown?.picture,
                  isStale: isChanged && own === null,
                  handlers: {
                    onPick: ({ node }) => Message.PickedNode({ node }),
                    onPoint: ({ node }) => Message.PointedNode({ node }),
                    onLeave: Message.LeftNode()
                  },
                  onMove: (frame) => Message.MovedCamera({ frame }),
                  onLeaveAll: Message.LeftGraph(),
                  onRun: Message.ClickedRun(),
                  name: `The graph that ${file} makes`
                }),
              talk !== undefined &&
                Talk(h, {
                  key: "talk",
                  props: {
                    id,
                    whole: talkOf(own !== null && !isRunning ? outputs : recorded, talk.looks),
                    ...(isWithin && { now: { talk: talkOf(until, talk.looks), at } })
                  }
                }),
              page !== undefined &&
                WebPage(h, {
                  address: page,
                  page: looks,
                  on: {
                    words: isWithin && Option.isSome(seen) ? undefined : (args ?? h.props.args),
                    isAtWork: isRunning,
                    onType: (typed) => Message.TypedArgs({ args: typed }),
                    onPress: (button) => Message.PressedInPage({ button })
                  }
                }),
              hasShell(shell) && Shell(h, shell),
              lasts(recorded) > 1500 &&
                Head(h, {
                  at: Math.min(1, at / all),
                  seconds: Math.min(at, isRunning ? all : lasts(outputs)) / 1000,
                  words: Array.join(
                    [
                      ...atWork(lanes, at),
                      Option.match(page === undefined ? Array.last(saysOf(printed)) : Array.last(wordsIn(looks)), {
                        onNone: () => "the start",
                        onSome: (text) => flat(text)
                      })
                    ],
                    ", "
                  ),
                  lanes,
                  all,
                  isRunning,
                  onMove: (moved) => Message.Pointed({ at: moved })
                }),
              h.div.class("program-made").children(Array.map(pictures, (each) => Picture(h, each)))
            ]
          }),
          h.ol
            .class("program-output")
            .attr("aria-label", `What ${file} prints`)
            .children(
              Array.map(printed, (each, index) => h.li.key(`${index}`).children(each.text)),
              Array.map(lastOf(saved), ({ path }) => h.li.key(path).children(`It saved ${path}.`))
            )
        )
      )
  }
})

/** What starts anew with each run. */
const started = ({ id }: Pick<ProgramOf, "id">) => ({
  run: { id, outputs: [], isRunning: true, now: 0 },
  moment: null,
  open: null,
  look: whole
})

const saysOf = (printed: ReadonlyArray<Printed>): ReadonlyArray<string> => Array.map(printed, ({ text }) => text)

type Opened = { readonly id: string; readonly name: string | null } | null

/** The file that is open in place of the program's own, if the program has it. */
const fileOf = ({ files = [], id, open }: Pick<ProgramOf, "files" | "id" | "open">, opened: Opened) => {
  const wanted = opened?.id === id ? opened.name : open
  return Array.findFirst(files, (each) => each.name === wanted)
}

interface Named<M> {
  readonly name: string
  readonly note?: string | undefined
  readonly isOpen: boolean
  readonly onPick: M
}
const FileName = <M>(h: Html.H<M>, { isOpen, name, note, onPick }: Named<M>) =>
  h.button
    .key(name)
    .class("program-name", isOpen && "is-open")
    .attrs({ type: "button", "aria-pressed": isOpen ? "true" : "false" })
    .on("click", onPick)
    .children(name, note !== undefined && h.span(` ${note}`))

const rowKey = (rows: ReadonlyArray<number> | undefined, line: number): string =>
  `${Option.getOrElse(
    Option.flatMap(Option.fromUndefinedOr(rows), (all) => Array.get(all, line)),
    () => line
  )}`

/** Of what someone changed, in whichever version of the file, what this one has, by the lines of this one. */
const ownValues = (
  { rows, settings }: { readonly rows?: ReadonlyArray<number> | undefined; readonly settings: ReadonlyArray<Setting> },
  values: Values
): Values =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(settings, ({ column, line, value }) =>
        Option.map(
          Option.filter(Record.get(values, `${rowKey(rows, line)}:${column}`), (each) => each !== value),
          (each) => [keyOf(line, column), each] as const
        )
      )
    )
  )

/**
 * A program, and with each of its lines what the line printed and when. It
 * runs in the page, with the real library, against a ComfyUI that the page
 * plays, and with other values if a reader puts some in the code. Until
 * someone runs it, it shows the run of the site's build.
 */
import { Array, Equal, HashMap, Option, Record, Schema } from "effect"
import { Command, Component, type Renderer, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import type { Line } from "../data/Doc.ts"
import { FrameOf } from "../viewer/Camera.ts"
import { Aloud } from "../ui/Aloud.ts"
import { Button } from "../ui/Button.ts"
import { CodeBlock } from "../ui/Code.ts"
import { CopyButton } from "../ui/CopyButton.ts"
import { keyOf } from "./forPage.ts"
import { Graph, Look, whole } from "./Graph.ts"
import { KeepInSight } from "./KeepInSight.ts"
import { linesOn, nodeOn } from "./links.ts"
import { Beside, Output, Program as ProgramOf, type Setting } from "./Output.ts"
import { PressInPage, RunProgram } from "./Programs.ts"
import { FieldRef, Picture, Row, ValueRef } from "./Row.ts"
import { flat, lastOf, type Printed, type Saved, sourceWith, stretchesOf, telling, type Values } from "./rows.ts"
import { sayingOf } from "./saying.ts"
import { hasShell, Shell } from "./Shell.ts"
import { Talk } from "./Talk.ts"
import { talkOf } from "./talking.ts"
import { Head, Scale } from "./Time.ts"
import { shownAt } from "./turns.ts"
import { WebPage, wordsIn } from "./WebPage.ts"
import { atWork, lanesOf } from "./works.ts"

const ValueOf = Schema.Union([Schema.String, Schema.Finite])
const ValuesOf = Schema.Record(Schema.String, ValueOf)
const CodeRef = Html.ref("ProgramCode", "pre")

/** What had the focus is gone, and this is in its place. */
const focus = <N extends HTMLElement>(ref: Renderer.Ref<N>) =>
  HtmlCommand.focus(ref, () => Component.noop, { preventScroll: true })

const Message = UiSchema.TaggedEnum({
  ClickedRun: {},
  ClickedStop: {},
  /** Someone looks into one of the files beside it, or back into its own. */
  PickedFile: { name: Schema.NullOr(Schema.String) },
  Heard: { output: Output },
  /** The page has no code or files to run it with. */
  Failed: { problem: Schema.String },
  Ticked: { delta: Schema.Finite },
  /** Someone went back to a moment of the run, from 0 to 1. */
  Pointed: { at: Schema.Finite },
  /** A value in the code, by its line's key and its column. */
  OpenedValue: { key: Schema.String },
  TypedValue: { key: Schema.String, value: ValueOf },
  ClosedValue: {},
  /** Someone wants the value that was there before they typed. */
  CancelledValue: {},
  ClickedReset: {},
  /** Someone uses its web page. */
  TypedInPage: { words: Schema.String },
  PressedInPage: { button: Schema.String },
  Unfolded: { from: Schema.Int },
  /** At a line that makes a node, or at the node. */
  PointedNode: { node: Schema.String },
  LeftNode: {},
  PickedNode: { node: Schema.String },
  MovedCamera: { frame: FrameOf },
  LeftGraph: {}
})

const isPrinted = Output.guards.Printed
const isSaved = Output.guards.Saved
const isShown = Output.guards.Shown

const lasts = (outputs: ReadonlyArray<Output>): number =>
  Array.match(outputs, { onEmpty: () => 0, onNonEmpty: (all) => Array.lastNonEmpty(all).at })
const ofLine = <A extends Printed | Saved>(outputs: ReadonlyArray<A>, index: number): ReadonlyArray<A> =>
  Array.filter(outputs, ({ line }) => line === index)

/** The pictures that no shown line saved, each as it is now. */
const unplaced = (saved: ReadonlyArray<Saved>) =>
  Array.filter(lastOf(saved), ({ href, line }) => href !== undefined && line === undefined)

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
        /** What it had in the place of values. */
        values: ValuesOf,
        outputs: Schema.Array(Output),
        isRunning: Schema.Boolean,
        /** How long it has been going. */
        now: Schema.Finite
      })
    ),
    /** The moment of a run that someone went back to, from 0 to 1. */
    moment: Schema.NullOr(Schema.Struct({ id: Schema.String, at: Schema.Finite })),
    /** What someone put in the place of values, each by its line's key and its column. */
    values: ValuesOf,
    /** What they typed into its web page. */
    words: Schema.NullOr(Schema.String),
    /** The value that they are at, and what they had put there earlier. */
    open: Schema.NullOr(Schema.Struct({ key: Schema.String, before: Schema.NullOr(ValueOf) })),
    unfolded: Schema.Array(Schema.Int),
    /** The file that someone opened of a version of the program, which is its own if it has no name. */
    file: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) })),
    /** The node that someone points at, here or in the code, and what of the graph they look at. */
    pointed: Schema.NullOr(Schema.String),
    look: Look
  }),
  message: Message,
  // The run ends when someone leaves the page or loads it again. What it printed stays. A web page that it
  // showed doesn't, since that would still say how far it is.
  restore: (model) =>
    model.run?.isRunning === true
      ? { ...model, run: Array.some(model.run.outputs, isShown) ? null : ended(model.run, "stopped") }
      : model
}).make({
  init: () => ({
    run: null,
    moment: null,
    values: {},
    words: null,
    open: null,
    unfolded: [],
    file: null,
    pointed: null,
    look: whole
  }),
  update: {
    ClickedRun: ($) => {
      const { open, words } = $.model
      const values = ownValues($.props, $.model.values)
      const step = $.evolve({ ...begun($.props.id, values), file: { id: $.props.id, name: null } }).run(
        running({ id: $.props.id, values, ...(words !== null && { visit: { words } }) })
      )
      return open === null ? step : step.run(focus(ValueRef.at(open.key)))
    },
    TypedInPage: ($, { words }) => $.evolve({ words, moment: null }),
    PressedInPage: ($, { button }) => {
      const { id, page } = $.props
      const { run } = $.model
      if (run?.id === id && run.isRunning) {
        return $.run(PressInPage.make({ id, button }).pipe(Command.asNoop))
      }
      const values = ownValues($.props, $.model.values)
      const words = $.model.words ?? page?.words ?? ""
      return $.evolve(begun(id, values)).run(running({ id, values, visit: { words, pressed: button } }))
    },
    ClickedStop: ($) => $.evolve({ run: ended($.model.run, "stopped") }).run(Command.interrupt(RunProgram)),
    Failed: ($, { problem }) =>
      $.evolve({
        run: ended($.model.run, "failed", (at) => [Output.cases.Printed.make({ at, text: problem, isError: true })])
      }),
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
    ClickedReset: ($) => $.evolve({ values: {}, run: null, moment: null }).run(focus(CodeRef)),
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
    const { look, moment, open, pointed, run, unfolded, values, words } = model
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
    // Until its page is there, it looks as it did at first.
    const seen = Array.findLast(until, isShown)
    const looks = Option.match(
      Option.orElse(seen, () => Array.findFirst(recorded, isShown)),
      { onNone: () => [], onSome: (each) => each.page }
    )
    const shell = {
      file,
      caller: h.props.caller,
      isStarted: h.props.isStarted === true,
      printed: Array.filter(printed, ({ line }) => line === undefined),
      pictures: unplaced(saved),
      isAwaited: unplaced(before.saved).length > unplaced(saved).length
    }
    const current = Option.flatMapNullishOr(isWithin ? Array.last(printed) : Option.none(), ({ line }) => line)
    const now = ownValues(h.props, values)
    const isChanged = Record.size(now) > 0
    // What it did with other values isn't what the code beside it does.
    const isStale = !Equal.equals(own?.values ?? {}, now)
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
      .class("program", isRunning && "is-running", isStale && "is-stale", folds && "is-folded")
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
                Button(h, { small: true, look: "quiet", icon: "undo", onPress: Message.ClickedReset() }).children(
                  "Undo changes"
                ),
              CopyButton(h, {
                key: "copy",
                props: {
                  text: Option.match(
                    Option.filter(other, (each) => Beside.guards.Code(each)),
                    {
                      onNone: () => sourceWith(code, settings, now),
                      onSome: (each) => each.code.source
                    }
                  ),
                  name: "Copy the code",
                  small: true
                }
              }),
              isRunning
                ? Button(h, { small: true, look: "outline", icon: "stop", onPress: Message.ClickedStop() }).children(
                    "Stop"
                  )
                : Button(h, { small: true, icon: "play", onPress: Message.ClickedRun() }).children("Run it")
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
                .attrs({ tabindex: "0", role: "group", "aria-label": `The code of ${file}` })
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
                  isStale,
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
                  address: page.address,
                  page: looks,
                  on: {
                    words: isWithin && Option.isSome(seen) ? undefined : (words ?? page.words),
                    isAtWork: isRunning,
                    onType: (typed) => Message.TypedInPage({ words: typed }),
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
                      Option.match(
                        page === undefined
                          ? Option.map(Array.last(printed), ({ text }) => text)
                          : Array.last(wordsIn(looks)),
                        { onNone: () => "the start", onSome: (text) => flat(text) }
                      )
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
            ),
          Aloud(h, own === null ? undefined : sayingOf(own.outputs))
        )
      )
  }
})

/** What starts anew with each run. */
const begun = (id: string, values: Values) => ({
  run: { id, values, outputs: [], isRunning: true, now: 0 },
  moment: null,
  open: null,
  look: whole
})

const running = (args: Parameters<typeof RunProgram.make>[0]) =>
  RunProgram.make(args).pipe(
    Command.match({
      onSuccess: (output) => Message.Heard({ output }),
      onFailure: ({ message: problem }) => Message.Failed({ problem })
    })
  )

interface Run {
  readonly outputs: ReadonlyArray<Output>
  readonly now: number
}
/** The run as it was when it stopped, with what there is to say of that. */
const ended = <A extends Run>(
  run: A | null,
  how: "failed" | "stopped",
  last: (at: number) => ReadonlyArray<Output> = () => []
) =>
  run && {
    ...run,
    outputs: [...run.outputs, ...last(run.now), Output.cases.Ended.make({ at: run.now, how })],
    isRunning: false
  }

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

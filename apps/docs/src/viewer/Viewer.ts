/**
 * A workflow as code and as a graph, side by side, and linked value by value.
 * Point at a line, and a cable swings to its node. Choose it, and the camera
 * flies there, into a subgraph if that is where it is. While a run plays, both
 * show how far it is, and pointing only outlines a node: the camera and what
 * is dimmed are the run's. What plays it, lays the graph out and moves the
 * camera is in one bar over the graph, as on a video.
 */
import { Array, Effect, Equal, Option, Record, Schema, String } from "effect"
import { Changes, none } from "../engine/changes.ts"
import { Command, Component, Mount, type Renderer, UiSchema, type View } from "effect/ui"
import { Html, HtmlCommand, HtmlKeyboard } from "effect/ui/html"
import { Arrangement, Doc, edge, Key, type Line, type LinkedCode, type Statement as Lines } from "../data/Doc.ts"
import { lastOf } from "../data/lastOf.ts"
import { layouts } from "../data/layouts.ts"
import { Turn } from "../run/Recording.ts"
import { Button } from "../ui/Button.ts"
import { Cable } from "../ui/Cable.ts"
import { Choice } from "../ui/Choice.ts"
import { CodeToken, lineOf } from "../ui/Code.ts"
import { CopyButton } from "../ui/CopyButton.ts"
import type { IconName } from "../ui/Icon.ts"
import { IconButton } from "../ui/IconButton.ts"
import { Segments } from "../ui/Segments.ts"
import { FrameOf, SizeOf } from "./Camera.ts"
import { shareInSight, type Size } from "./flight.ts"
import { endOf } from "./FocusStatement.ts"
import { type PointedAt, PointInCode } from "./PointInCode.ts"
import { ScrubNumbers, Steps } from "./Scrub.ts"
import { endAt, Stage } from "./Stage.ts"
import { type CodeHandlers, EndRef, itself, type Progress, type State, Statement, StatementRef } from "./Statements.ts"
import {
  boxOf,
  canvasIn,
  closeUp,
  find,
  type Focus,
  type Found,
  type Frame,
  frameOf,
  isAtOrIn,
  isIn,
  type Lighted,
  meant,
  pathTo,
  type Placed,
  seen,
  together,
  type World,
  worldOf
} from "./world.ts"

const Language = Schema.Literals(["typescript", "json"])
const isLanguage = Schema.is(Language)
const isArrangement = Schema.is(Arrangement)

const FocusOf = Schema.Struct({ node: Schema.String, input: Schema.optional(Schema.String) })

/** What someone looks at. Whoever shows the viewer keeps it, and can change it. */
export const Look = Schema.Struct({
  chosen: Schema.NullOr(FocusOf),
  /** The canvas that the camera is in: empty for the outer one, else the id of a subgraph's node. */
  level: Schema.String,
  /** Where someone moved the camera to. */
  moved: Schema.NullOr(FrameOf)
})
export type Look = typeof Look.Type

/** What someone points at, and what was chosen then. Once something else is, it doesn't count any more. */
const Pointed = Schema.Struct({ focus: FocusOf, during: Schema.String })

const nameOf = (chosen: Look["chosen"]): string => (chosen === null ? "" : `${chosen.node}/${chosen.input ?? ""}`)

/** Words beside the code that someone points at: what they are about, and where a cable leaves them, as a selector. */
export const Words = Schema.Struct({ focus: FocusOf, from: Schema.String })
export type Words = typeof Words.Type

/** All of the workflow. */
export const all: Look = { chosen: null, level: "", moved: null }

const Message = UiSchema.TaggedEnum({
  Started: {},
  Picked: { focus: FocusOf, on: Schema.Literals(["code", "canvas"]) },
  PointedInCode: { focus: Schema.NullOr(FocusOf), during: Schema.String },
  PointedOnCanvas: { focus: FocusOf },
  Left: {},
  /** Someone has stayed at this in the code for a moment, or at nothing. */
  Stayed: { sought: Schema.NullOr(Pointed) },
  /** The pane with the graph has this size. */
  Sized: { size: SizeOf },
  Folded: { of: Key },
  /** The canvas of a subgraph, or the outer one. */
  Entered: { level: Schema.String },
  MovedCamera: { frame: FrameOf },
  /** This many times closer. */
  ClickedZoom: { times: Schema.Finite },
  ClickedFit: {},
  PickedLanguage: { language: Schema.String },
  ClickedReset: {},
  ClickedRun: {},
  PickedArrangement: { arrangement: Schema.String },
  ClickedSave: {},
  Arrived: { travel: Schema.Int },
  Scrubbed: { steps: Steps },
  /**
   * Of what is chosen, to the canvas it is on, and from there to the canvas around that.
   * What had the focus in the code of a node is gone then.
   */
  SteppedOut: { from: Schema.NullOr(Schema.String) },
  PressedNothing: {},
  Showed: {}
})
type Message = typeof Message.Type

const inCode = {
  onPick: (focus: Focus) => Message.Picked({ focus, on: "code" }),
  onStepOut: (from: string) => Message.SteppedOut({ from }),
  onFold: (of: Key) => Message.Folded({ of })
}
const onCanvas = {
  onLeave: Message.Left(),
  onPick: (focus: Focus) => Message.Picked({ focus, on: "canvas" }),
  onPoint: (focus: Focus) => Message.PointedOnCanvas({ focus })
}

/** A pointer that only crosses the code moves no camera. */
const Stay = Command.make("docs/viewer/Stay", { mode: "switch" }, () => Effect.sleep("180 millis"))

/** The innermost canvas that fills most of what the camera shows. */
const around = (world: World, frame: Frame): Placed =>
  Option.getOrElse(
    Array.findLast(world.levels, ({ level: { box, id }, place }) => {
      const [left, top] = [place.x + (box.x - edge) * place.scale, place.y + (box.y - edge) * place.scale]
      const [width, height] = [(box.width + 2 * edge) * place.scale, (box.height + 2 * edge) * place.scale]
      const holds = frame.x > left && frame.x < left + width && frame.y > top && frame.y < top + height
      return id === "" || (holds && (width > frame.width * 0.7 || height > frame.height * 0.7))
    }),
    () => world.levels[0]
  )

/** What of a workflow's canvases is near enough to be drawn: those around the camera, and those in the one it is in. */
const near = (world: World, inside: Placed): ReadonlyArray<Placed> => {
  const { id } = inside.level
  const path = [...pathTo(world, id), inside]
  const within = Array.filter(world.levels, ({ level }) => {
    const rest =
      id === "" ? level.id : String.startsWith(level.id, `${id}:`) ? String.slice(level.id, id.length + 1) : ""
    return rest !== "" && !String.includes(rest, ":")
  })
  return [...path, ...within]
}

const close = (found: Option.Option<Found>, otherwise: () => Frame): Frame =>
  Option.match(found, { onNone: otherwise, onSome: (each) => closeUp(each) })

/** Where the camera is to be. */
const frameFor = (world: World, { chosen, level, moved }: Look, turn: Turn | undefined): Frame => {
  const whole = () => frameOf(world.levels[0])
  if (moved !== null) {
    return moved
  }
  if (turn !== undefined) {
    // A run is watched from afar, and what comes out of it from up close.
    const made = Option.flatMap(world.result, ({ node }) => find(world, { node }))
    return turn.now === null ? close(made, () => whole()) : whole()
  }
  const held = Option.flatMap(Option.fromNullOr(chosen), (each) => seen(world, each, level))
  return close(
    Option.map(held, ({ found }) => found),
    () => Option.match(canvasIn(world, level), { onNone: () => whole(), onSome: (inner) => frameOf(inner) })
  )
}

/** Where it is while someone points at this beside the graph: there, if most of it would be out of sight. */
const frameToSee = (world: World, frame: Frame, focus: Focus | null, pane: Size | null): Frame => {
  const { level } = around(world, frame)
  return close(
    Option.flatMap(Option.fromNullOr(focus), (each) =>
      Option.filter(
        Option.map(seen(world, each, level.id), ({ found }) => found),
        (found) =>
          !isAtOrIn(found.level.id, level.id) || (pane !== null && shareInSight(frame, pane, boxOf(found)) < 0.8)
      )
    ),
    () => frame
  )
}

type Row = { readonly line: Line } | { readonly statement: Lines; readonly found: Found }

/** A row for each statement that writes a node, and for each other line. */
const rowsOf = lastOf((code: LinkedCode, world: World): ReadonlyArray<Row> => {
  const starts = new Map(Array.map(code.statements, (each) => [each.from, each] as const))
  const isInside = (line: number) => Array.some(code.statements, ({ from, to }) => line > from && line <= to)
  return Array.flatMap(code.lines, (line, index): ReadonlyArray<Row> => {
    const statement = starts.get(index)
    const found = statement === undefined ? Option.none() : Record.get(world.nodes, statement.node)
    return statement !== undefined && Option.isSome(found)
      ? [{ statement, found: found.value }]
      : isInside(index)
        ? []
        : [{ line }]
  })
})

const progressOf = (turn: Turn | undefined, node: string): Progress =>
  turn === undefined || turn.now === null
    ? "none"
    : turn.now.node === node
      ? turn.broke === undefined
        ? "now"
        : "broke"
      : Array.contains(turn.done, node)
        ? "done"
        : "waiting"

const Source = <M>(
  h: Html.H<M>,
  code: LinkedCode,
  world: World,
  options: {
    readonly chosen: Look["chosen"]
    readonly pointed: Focus | null
    readonly turn: Turn | undefined
    readonly yours: Changes
    readonly odd: ReadonlyArray<Focus>
    readonly unfolded: ReadonlyArray<Key>
    readonly card: View.Outlet
    readonly help: View.Outlet
    readonly handlers: CodeHandlers<M>
    /** Someone points at this in it, or at nothing any more. */
    readonly onPoint: (at: PointedAt) => M
  }
) => {
  const { card, chosen, handlers, help, odd, onPoint, pointed, turn, unfolded, yours } = options
  const broke = turn?.broke === undefined ? undefined : `${turn.broke.type}: ${turn.broke.message}`
  const lit = pointed === null ? [] : together(world, pointed)
  const isPointed = (node: string) =>
    pointed !== null &&
    (pointed.node === node || isIn(node, pointed.node) || Array.some(lit, (each) => each.node === node))
  return h.pre
    .ref(CodeRef)
    .class("code linked")
    .attr("tabindex", "-1")
    .attr("data-chosen", nameOf(chosen))
    .onMount(PointInCode().pipe(Mount.map((at) => onPoint(at))))
    .children(
      h.code.children(
        Array.map(rowsOf(code, world), (row, index) => {
          if ("line" in row) {
            return h.div
              .key(`line-${index}`)
              .children(lineOf(h, row.line).children(Array.map(row.line, (token) => CodeToken(h, token))), "\n")
          }
          const { found, statement } = row
          const { node } = statement
          const isChosen = chosen?.node === node
          const state: State = isChosen ? "chosen" : isPointed(node) ? "pointed" : "none"
          const input = isChosen ? chosen.input : undefined
          const isBroken = broke !== undefined && turn?.now?.node === node
          const over = Option.getOrUndefined(
            Option.map(
              Array.findFirst(lit, (each) => each.node === node),
              ({ key }) => key
            )
          )
          return h.div.key(node).children(
            h.lazy(
              Statement<M>,
              statement,
              code.lines,
              found,
              state,
              input,
              over,
              progressOf(turn, node),
              // As text, which stays equal while nothing changes.
              Option.match(Record.get(yours, node), {
                onNone: () => "",
                onSome: (values) => Array.join(Record.keys(values), " ")
              }),
              Array.join(
                Array.map(
                  Array.filter(odd, (each) => each.node === node),
                  (each) => each.input ?? itself
                ),
                " "
              ),
              Array.join(
                Array.map(
                  Array.filter(unfolded, (each) => each.node === node),
                  ({ key }) => key
                ),
                " "
              ),
              handlers,
              isChosen && input !== undefined ? card : undefined,
              isBroken ? broke : undefined,
              isBroken ? help : undefined
            )
          )
        })
      )
    )
}

/** What the graph has someone wait for, or couldn't do. */
const newsOf = (isArranging: boolean, file: "writing" | "refused" | undefined): string =>
  isArranging
    ? "Arranging nodes"
    : file === "writing"
      ? "Writing the file"
      : file === "refused"
        ? "The file couldn\u2019t be written"
        : ""

const lens: ReadonlyArray<readonly [IconName, string, Message]> = [
  ["minus", "Zoom out", Message.ClickedZoom({ times: 1 / 1.5 })],
  ["plus", "Zoom in", Message.ClickedZoom({ times: 1.5 })],
  ["fit", "Show all of it", Message.ClickedFit()]
]

const menu = Array.map(layouts, (each) => ({ ...each, layout: each.value }))

const back = HtmlKeyboard.shortcuts([{ key: "Escape", message: Message.SteppedOut({ from: null }), whileTyping: true }])

const stay = (sought: typeof Pointed.Type | null) => Stay.make().pipe(Command.map(() => Message.Stayed({ sought })))

/** What someone points at, unless something else has been chosen since. */
const still = (pointed: typeof Pointed.Type | null, { chosen }: Look): Focus | null =>
  pointed !== null && pointed.during === nameOf(chosen) ? pointed.focus : null

const CodeRef = Html.ref("ViewerCode", "pre")

/** What had the focus is gone, and this is in its place. */
const focusOn = <N extends HTMLElement>(ref: Renderer.Ref<N>) =>
  HtmlCommand.focus(ref, () => Component.noop, { preventScroll: true })

export const Viewer = Html.component({
  name: "Viewer",
  props: Schema.Struct({
    title: Schema.String,
    doc: Doc,
    look: Look,
    /** The values that are not the workflow's own any more. */
    yours: Schema.optional(Changes),
    /** How far a run is, while one plays or right after it. */
    turn: Schema.optional(Turn),
    /** The run goes on, and has the camera. */
    isPlaying: Schema.optional(Schema.Boolean),
    /** What the workflow made, when that is not the recipe's own picture. */
    picture: Schema.optional(Schema.String),
    /** It makes something else by now, as it is set. */
    isStale: Schema.optional(Schema.Boolean),
    /** How the workflow was drawn before its nodes went somewhere else. Each such travel has a number of its own. */
    travel: Schema.optional(Schema.Struct({ id: Schema.Int, from: Doc })),
    /** The layout that someone asked for, which the drawing can't have yet. */
    arrangement: Arrangement,
    /** The nodes are to go somewhere else, and where to is not known yet. */
    isArranging: Schema.optional(Schema.Boolean),
    /** Its file is being written, or can't be. */
    file: Schema.optional(Schema.Literals(["writing", "refused"])),
    /** What someone points at in the words around the code. */
    words: Schema.optional(Words),
    /** The nodes and inputs that there is something to say of, to be marked in the code. */
    odd: Schema.optional(Schema.Array(FocusOf))
  }),
  model: Schema.Struct({
    /** The page runs. The first picture is the one that the server wrote, with the outer canvas alone. */
    started: Schema.Boolean,
    language: Language,
    pointed: Schema.NullOr(Pointed),
    /** What the camera shows for as long as someone points at it in the code. */
    sought: Schema.NullOr(Pointed),
    pane: Schema.NullOr(SizeOf),
    unfolded: Schema.Array(Key),
    /** The last travel that is over. */
    arrived: Schema.Int
  }),
  message: Message,
  events: UiSchema.TaggedEnum({
    Looked: { look: Look },
    /** A number was dragged this many steps up, or down. */
    RequestedSteps: { of: Key, by: Schema.Int },
    RequestedReset: {},
    RequestedRun: {},
    RequestedArrangement: { arrangement: Arrangement },
    /** The file, with the nodes where they are here. */
    RequestedFile: {}
  }),
  // Above and below the code, in the bar over the graph, under the value that is chosen, and under what a node raised.
  slots: ["lead", "after", "strip", "machine", "card", "help"]
}).make({
  init: ($) =>
    $.set({
      started: false,
      language: "typescript",
      pointed: null,
      sought: null,
      pane: null,
      unfolded: [],
      arrived: 0
    }).run(HtmlCommand.waitForPaint(() => Message.Started())),
  update: ($, message) => {
    const world = worldOf($.props.doc)
    const { look } = $.props
    const to = (next: Look) => $.evolve({ pointed: null, sought: null }).emit({ _tag: "Looked", look: next })
    const pick = (chosen: Focus) =>
      to({
        chosen,
        level: Option.match(seen(world, chosen, look.level), {
          onNone: () => "",
          onSome: ({ found }) => found.level.id
        }),
        moved: null
      })
    return Message.match(message, {
      Started: () => $.evolve({ started: true }),
      Showed: () => $.model,
      Picked: ({ focus, on }) => {
        const chosen = meant(world, focus)
        return Option.match(canvasIn(world, chosen.node), {
          onSome: ({ level }) => to({ ...all, level: level.id }),
          onNone: () => {
            const next = pick(chosen)
            return on === "canvas"
              ? next.run(
                  HtmlCommand.scrollIntoView(StatementRef.at(chosen.node), () => Message.Showed(), {
                    behavior: "smooth",
                    block: "nearest"
                  })
                )
              : next
          }
        })
      },
      PointedInCode: ({ during, focus }) => {
        const pointed = focus === null ? null : { focus: meant(world, focus), during }
        return $.evolve({ pointed }).run(stay(pointed))
      },
      PointedOnCanvas: ({ focus }) =>
        $.evolve({ pointed: { focus: meant(world, focus), during: nameOf(look.chosen) } }),
      Left: () => $.evolve({ pointed: null }),
      Stayed: ({ sought }) => $.evolve({ sought }),
      Sized: ({ size }) => $.evolve({ pane: size }),
      Folded: ({ of }) => {
        const others = Array.filter($.model.unfolded, (each) => !Equal.equals(each, of))
        return $.evolve({ unfolded: others.length < $.model.unfolded.length ? others : [...others, of] })
      },
      Entered: ({ level }) => to({ ...all, level }),
      MovedCamera: ({ frame }) => $.emit({ _tag: "Looked", look: { ...look, moved: frame } }),
      ClickedZoom: ({ times }) => {
        const { height, most, width, ...middle } = frameFor(world, look, $.props.turn)
        const moved = { ...middle, width: width / times, height: height / times, most: most * Math.max(1, times) }
        return $.emit({ _tag: "Looked", look: { ...look, moved } })
      },
      ClickedFit: () => to({ ...all, level: look.moved === null && look.chosen === null ? "" : look.level }),
      PressedNothing: () => (look.chosen === null ? $.model : to({ ...look, chosen: null })),
      SteppedOut: ({ from }) => {
        const above = Option.map(Array.last(pathTo(world, look.level)), ({ level }) => level.id)
        const step = to({ ...all, level: look.chosen === null ? Option.getOrElse(above, () => "") : look.level })
        return from === null ? step : step.run(focusOn(EndRef.at(from)))
      },
      PickedLanguage: ({ language }) => (isLanguage(language) ? $.evolve({ language }) : $.model),
      ClickedReset: () => $.emit({ _tag: "RequestedReset" }).run(focusOn(CodeRef)),
      ClickedRun: () => $.emit({ _tag: "RequestedRun" }),
      PickedArrangement: ({ arrangement }) =>
        isArrangement(arrangement)
          ? $.evolve({ pointed: null, sought: null }).emit({ _tag: "RequestedArrangement", arrangement })
          : $.model,
      ClickedSave: () => $.emit({ _tag: "RequestedFile" }),
      Arrived: ({ travel }) => $.evolve({ arrived: travel }),
      Scrubbed: ({ steps: { by, isFirst, of } }) => {
        const { input, node } = meant(world, { node: of.node, input: of.key })
        const step = isFirst ? pick({ node, input }) : $
        return input === undefined ? $.model : step.emit({ _tag: "RequestedSteps", of: { node, key: input }, by })
      }
    })
  },
  view: (h, { arrived, language, pane, pointed: mine, sought, started, unfolded }) => {
    const { arrangement, doc, file, isArranging = false, isPlaying = false, isStale = false, look, odd = [] } = h.props
    const { picture, title, travel, turn, words, yours = none } = h.props
    const { chosen, level } = look
    const own = still(mine, look)
    const said = own === null ? words : undefined
    const under = own ?? words?.focus ?? null
    // Someone at work on a value goes over the rest of its node all the time.
    const pointed = under?.input === undefined && under?.node === chosen?.node && turn === undefined ? null : under
    const world = worldOf(doc)
    const code = doc.code[language]
    const [outer] = world.levels
    const whole = frameOf(outer)
    const lightAt = (focus: Focus | null, canvas: string): Option.Option<Lighted> =>
      Option.flatMap(Option.fromNullOr(focus), (each) => seen(world, each, canvas))
    const held = lightAt(chosen, level)
    // A run has the camera for as long as it plays, wherever someone points.
    const isWatched = turn !== undefined && isPlaying
    const frame = frameToSee(
      world,
      frameFor(world, look, turn),
      isWatched ? null : (still(sought, look) ?? words?.focus ?? null),
      pane
    )
    const inside = around(world, frame)
    const from =
      travel === undefined || travel.id <= arrived || inside.level.id !== "" ? undefined : travel.from.levels[0]
    const over = lightAt(pointed, inside.level.id)
    // The cable is from the lines of a node, or from words about it, to where someone on this canvas sees it.
    const linked = Option.all({
      from: Option.flatMap(
        find(world, said?.focus ?? pointed ?? (turn === undefined ? chosen : null)),
        ({ node, statement }) =>
          said !== undefined
            ? Option.some({ end: said.from, node })
            : Option.map(statement, () => ({ end: endOf(node.id), node }))
      ),
      to: Option.orElse(over, () => held)
    })
    return h.div
      .class("viewer")
      .onMount(ScrubNumbers().pipe(Mount.map((steps) => Message.Scrubbed({ steps }))))
      .on("keydown", (each) => back(each))
      .children(
        h.div.class("sheet").children(
          h.slots.lead,
          h.div.class("source").children(
            h.div.class("source-bar").children(
              Segments(h, {
                name: "Show the workflow as",
                value: language,
                items: [
                  { value: "typescript", label: "TypeScript" },
                  { value: "json", label: "JSON" }
                ],
                onPick: (value) => Message.PickedLanguage({ language: value })
              }),
              h.div.class("source-actions").children(
                !Record.isEmptyRecord(yours) &&
                  Button(h, { look: "quiet", small: true, icon: "undo", onPress: Message.ClickedReset() }).children(
                    "Undo all changes"
                  ),
                CopyButton(h, {
                  key: "copy",
                  props: { text: code.source, name: "Copy", look: "quiet", small: true }
                })
              )
            ),
            Source(h, code, world, {
              chosen,
              pointed,
              turn,
              yours,
              odd,
              unfolded,
              card: h.slots.card,
              help: h.slots.help,
              handlers: inCode,
              onPoint: (at) => Message.PointedInCode(at)
            })
          ),
          h.slots.after
        ),
        h.div.class("table graph-pane canvas-scope", isWatched && "is-playing").children(
          Stage(h, {
            world,
            frame,
            whole,
            drawn: started ? near(world, inside) : [outer],
            inside,
            chosen: held,
            pointed: over,
            turn,
            picture,
            isStale,
            from,
            onArrive: Message.Arrived({ travel: travel?.id ?? 0 }),
            onRun: Message.ClickedRun(),
            handlers: onCanvas,
            onMove: (next) => Message.MovedCamera({ frame: next }),
            onSize: (size) => Message.Sized({ size }),
            onLeaveAll: Message.PressedNothing(),
            name: `The graph of ${title}`
          }),
          inside.level.id !== "" &&
            h.nav
              .key("trail")
              .class("trail")
              .attr("aria-label", "Where you are in the graph")
              .children(
                Array.map([...pathTo(world, inside.level.id), inside], ({ level: each }) =>
                  h.button
                    .key(each.id)
                    .attrs({
                      type: "button",
                      "aria-current": each === inside.level && chosen === null ? "true" : undefined
                    })
                    .on("click", Message.Entered({ level: each.id }))
                    .children(each.id === "" ? title : each.title)
                )
              ),
          h.div.class("controls", (isArranging || file !== undefined) && "is-busy").children(
            h.slots.strip,
            h.div.class("controls-end").children(
              h.p.class("controls-news").attr("role", "status").children(newsOf(isArranging, file)),
              Choice(h, {
                key: "layout",
                props: {
                  name: "Layout",
                  title: "Layout",
                  look: "button",
                  icon: "layout",
                  value: arrangement,
                  options: menu
                },
                onEmit: { Picked: ({ value }) => Message.PickedArrangement({ arrangement: value }) }
              }),
              h.slots.machine,
              IconButton(h, {
                icon: "save",
                name: "Download",
                small: true,
                busy: isArranging || file === "writing",
                onPress: Message.ClickedSave()
              }).class("controls-save"),
              h.div
                .class("controls-zoom")
                .attrs({ role: "group", "aria-label": "Zoom" })
                .children(
                  Array.map(lens, ([icon, name, message]) =>
                    IconButton(h, { icon, name, small: true, onPress: message }).key(icon)
                  )
                )
            )
          )
        ),
        Cable(h, {
          from: Option.match(linked, { onNone: () => ":not(*)", onSome: ({ from: source }) => source.end }),
          to: Option.map(linked, ({ to }) => endAt(to)),
          wire: Option.match(linked, { onNone: () => "", onSome: ({ from: source }) => source.node.type })
        })
      )
  }
})

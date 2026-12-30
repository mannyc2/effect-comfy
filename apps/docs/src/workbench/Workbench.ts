/**
 * A workflow to work on: its code and its graph, the values you set in it, and
 * what it makes when you run it. Around that, each page has words of its own.
 */
import { Array, Effect, Equal, Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema, type View } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import type { ApiWorkflow } from "effect-comfy/workflow"
import { AskForYours, type Chosen, gpuFor, Machine, yoursIn } from "../app/Machine.ts"
import { MachineChoice } from "../app/MachineChoice.ts"
import { WaitForPage } from "../app/Still.ts"
import { GetLacking, type Lacking, needsIn, withLacking } from "../comfy/Lacking.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import { lastOf } from "../data/lastOf.ts"
import { Arrangement, Doc, Key, Value } from "../data/Doc.ts"
import { RecipePage, type Take } from "../data/RecipePage.ts"
import type { Cost } from "../data/Collection.ts"
import type { Finding } from "../describe/findings.ts"
import { Changes, changeOf, none, without, withValue } from "../engine/changes.ts"
import { Reopen, WarmUp, WriteFile } from "../engine/Engine.ts"
import { isValue } from "../data/isValue.ts"
import { fileOf } from "../engine/fileOf.ts"
import { Broken } from "../recipe/Broken.ts"
import { planOf } from "../recipe/plan.ts"
import { costOf, type Setup, setupOf, workflowOf } from "../recipe/Setup.ts"
import { keptOf } from "../run/again.ts"
import { Heard, RunBroke } from "../run/Heard.ts"
import { endOf, Moment, rateOf, type Recording, recordingOf, start, type Turn, turnOf } from "../run/Recording.ts"
import {
  begin,
  broken,
  brokeAt,
  heard,
  isAtEnd,
  Made,
  madeWith,
  movedTo,
  paceOf,
  paused,
  resumed,
  Run
} from "../run/Run.ts"
import { RunWorkflow } from "../run/Runner.ts"
import { type Named, Strip } from "../run/Strip.ts"
import { waitOf } from "../run/waiting.ts"
import { Aloud } from "../ui/Aloud.ts"
import { Button } from "../ui/Button.ts"
import { Notice } from "../ui/Notice.ts"
import { SaveFile } from "../ui/SaveFile.ts"
import { type About, CardRef, ValueCard } from "../value/Card.ts"
import { stepped } from "../value/step.ts"
import { RollSeed } from "../value/RollSeed.ts"
import { all as whole, Look, Viewer, Words } from "../viewer/Viewer.ts"
import { FocusStatement, GoToStatement } from "../viewer/FocusStatement.ts"
import { find, inputOf, together, worldOf } from "../viewer/world.ts"
import { remarksOf, remarksOn } from "./remarks.ts"
import { sayingOf } from "./saying.ts"

const Message = UiSchema.TaggedEnum({
  /** The page is up, and shows what the workflow makes. */
  Started: {},
  Looked: { look: Look },
  /** Something on the page leads to a node, or to one of its inputs. */
  WentTo: { chosen: Look.fields.chosen },
  /** Someone left the card of a value with the keyboard. What had the focus is gone then. */
  LeftCard: {},
  /** Someone chose another card, or connected a ComfyUI. */
  ChangedMachine: {},
  /** Someone wants it to run on a ComfyUI of their own. */
  RequestedConnect: {},
  RequestedRun: {},
  /** The run is to end where it is, and is gone. */
  RequestedStop: {},
  /** The clock is to go on from where it is. */
  RequestedPlay: {},
  RequestedPause: {},
  /** Someone, or a replay, moved the clock. */
  Reached: { moment: Moment, isByHand: Schema.Boolean },
  /** Someone who moved the clock lets it go there. */
  LetGo: { moment: Moment },
  HeardOf: { event: Heard },
  Broke: { error: RunBroke },
  /** All of these are one input, on the outside of a subgraph. */
  SetValue: { keys: Schema.Array(Key), value: Value },
  /** A number was dragged this many steps. */
  SteppedValue: { of: Key, by: Schema.Int },
  /** Several inputs, each with a value of its own. */
  SetValues: { values: Schema.Array(Schema.Struct({ of: Key, value: Value })) },
  ResetValue: { keys: Schema.Array(Key) },
  ResetAll: {},
  RequestedSeed: { keys: Schema.Array(Key) },
  /** The nodes are to go where a layout puts them, or back to where the file has them. */
  PickedArrangement: { arrangement: Arrangement },
  /** The camera has all of the graph in sight again. */
  SteppedBack: {},
  /** Someone wants the file as the page shows it. */
  RequestedFile: {},
  WroteFile: { editor: Schema.Unknown },
  FailedToWrite: {},
  /** Words around the code that are about a node. */
  PointedAtWords: { words: Words },
  LeftWords: {},
  /** The workflow is drawn with the values that are set. */
  Drew: { doc: Doc },
  /** Its nodes are somewhere else than they were, and the page is ready to show how they get there. */
  Departed: { doc: Doc },
  FailedDraw: { reason: Schema.String },
  /** Someone wants it to be tried once more. */
  RequestedDraw: {}
})

const namesOf = lastOf((doc: Doc): ReadonlyArray<Named> =>
  Array.flatMap(doc.levels, ({ nodes }) => Array.map(nodes, ({ id, title, type }) => ({ id, title, type })))
)
const recordingFor = lastOf((takes: ReadonlyArray<Take>, cost: Cost, gpu: Gpu, kept: ReadonlyArray<string>) =>
  recordingOf(takes, cost, gpu, kept)
)
/** What is odd, for the marks in the code. What only is good to know has none. */
const oddIn = lastOf((findings: ReadonlyArray<Finding>) =>
  Array.flatMap(findings, ({ at, weight }) => (at === undefined || weight === "known" ? [] : [at]))
)
const nothing: ReadonlyArray<string> = []
const needsFor = lastOf((workflow: ApiWorkflow.ApiWorkflow) => needsIn(workflow))
const allFindings = lastOf((findings: ReadonlyArray<Finding>, lacking: Lacking | undefined) =>
  withLacking(findings, lacking)
)

/** The camera goes back to all of the graph. The nodes wait for that, since from up close nobody sees where they go. */
const StepBack = Command.make("docs/workbench/StepBack", { mode: "switch" }, () => Effect.sleep("480 millis"))

/** What the graph and the code show of a run. */
const shownOf = (run: Run): Turn => {
  const { moment, preview, recording } = run
  const broke = brokeAt(run)
  return {
    ...turnOf(recording, moment, paceOf(run)),
    ...(preview !== null && { preview }),
    ...(broke !== null && { broke: { type: broke.type, message: broke.message } })
  }
}

/** What to say of an input that someone chose, if there is one. */
const aboutOf = (
  page: RecipePage,
  { chosen, doc }: { readonly chosen: Look["chosen"]; readonly doc: Doc },
  changes: Changes,
  gpu: Gpu
): Option.Option<Omit<About, "remarks"> & { readonly keys: ReadonlyArray<Key> }> => {
  const world = worldOf(doc)
  return Option.flatMap(find(world, chosen), ({ node }) =>
    Option.map(inputOf(node, chosen?.input), (input) => {
      const keys = together(world, { node: node.id, input: input.key })
      const key: Key = { node: node.id, key: input.key }
      const own = Option.flatMap(Record.get(workflowOf(page.doc), node.id), ({ inputs }) =>
        Option.filter(Record.get(inputs, input.key), (each) => isValue(each))
      )
      const mine = changeOf(changes, key)
      const nodeClass = Record.get(doc.classes, node.classType)
      const value = Option.orElse(mine, () => own)
      return {
        keys,
        input,
        value,
        before: Option.filter(own, () => Option.isSome(mine)),
        setting: Option.flatMap(nodeClass, ({ settings }) =>
          Array.findFirst(settings, (each) => each.key === input.key)
        ),
        usage: Array.findFirst(
          page.usage,
          ({ classType, input: name }) => classType === node.classType && name === input.key
        ),
        file: Array.findFirst(page.models, ({ file }) => Option.contains(value, file)),
        feed: Option.flatMap(Option.fromUndefinedOr(input.from), ({ node: from }) =>
          Option.map(find(world, { node: from }), ({ node: { id, title, type } }) => ({ key: id, title, type }))
        ),
        secondsWith: (each: Value) =>
          fitOf(costOf(page, withValue(changes, workflowOf(page.doc), keys, each)), gpu).seconds
      }
    })
  )
}

interface State {
  readonly changes: Changes
  readonly run: Run | null
  readonly ran: Changes | null
}

/** The run that goes on or is over, or else the one to expect with what is set. */
const clockOf = (page: RecipePage, { changes, ran, run }: State, gpu: Gpu) => {
  const setup = setupOf(page, changes)
  // Without a change, someone who asks for a run wants to see all of it.
  const isAgain = ran !== null && !Equal.equals(ran, changes)
  const kept = isAgain ? keptOf(setupOf(page, ran).workflow, setup.workflow) : nothing
  const recording: Recording = run?.recording ?? recordingFor(setup.takes, setup.cost, gpu, kept)
  return { setup, recording }
}

/** What a page can say of the workflow as it is set, and what it can ask for. */
export interface Bench {
  readonly page: RecipePage
  readonly changes: Changes
  /** With the values that are set. */
  readonly doc: Doc
  readonly setup: Setup
  readonly cost: Setup["cost"]
  readonly findings: ReadonlyArray<Finding>
  readonly gpu: Gpu
  /** The ComfyUI that runs go to, if someone connected theirs. */
  readonly yours: ReturnType<typeof yoursIn>
  /** What that one hasn't, once it has answered. */
  readonly lacking: Lacking | undefined
  readonly mode: Run["mode"]
  /** What a run after the last one comes to, of all the nodes. */
  readonly again: { readonly nodes: number; readonly of: number; readonly seconds: number } | undefined
  /** Something is set, and the workflow hasn't run with it. */
  readonly isChanged: boolean
  /** The run with what is set now, once there was one. */
  readonly made: Made | undefined
  /** How long all of it took on this ComfyUI, if that is known. */
  readonly took: number | undefined
  /** What the workflow makes as it is set, on the node that shows it, if that is known. */
  readonly result: { readonly node: string; readonly href: string } | null
}

/** What a page does with it. */
export const ask = {
  /** Opens the sheet that connects a ComfyUI. */
  connect: Message.RequestedConnect(),
  /** Runs it, or stops the run that goes on. */
  run: (mode: Run["mode"]) => (mode === "live" ? Message.RequestedStop() : Message.RequestedRun()),
  set: (key: Key, value: Value) => Message.SetValue({ keys: [key], value }),
  setAll: (values: ReadonlyArray<{ readonly of: Key; readonly value: Value }>) => Message.SetValues({ values }),
  /** Goes to a node, or to one of its inputs. */
  look: (chosen: Look["chosen"]) => Message.WentTo({ chosen }),
  /** Shows what words are about while someone points at them. */
  point: (words: Words) => Message.PointedAtWords({ words }),
  leave: Message.LeftWords()
}
export type Asked = typeof Message.Type

/** A workbench with a page's own words above the code, and below it. */
export const makeWorkbench = <R1 = never, R2 = never>(options: {
  readonly name: string
  /** It plays a run once the page is up. */
  readonly plays?: boolean
  /** A workflow that comes as it was saved is put in order once the page is up. */
  readonly tidies?: boolean
  readonly lead: (h: Html.H<Asked>, bench: Bench) => View.Content<Asked, R1>
  readonly after?: (h: Html.H<Asked>, bench: Bench) => View.Content<Asked, R2> | false
}) =>
  Html.component({
    name: options.name,
    props: RecipePage,
    model: Schema.Struct({
      look: Look,
      /** What you set to something else than the recipe has. */
      changes: Changes,
      /** The workflow drawn with that. Until it is, the page shows the last one. */
      drawn: Schema.NullOr(Doc),
      /** What was set in what the page shows. */
      drawnWith: Changes,
      /** Why it couldn't be drawn as it is set now. */
      undrawn: Schema.NullOr(Schema.String),
      arrangement: Arrangement,
      /** The camera is on its way back to all of the graph, and the nodes wait for that. */
      stepsBack: Schema.Boolean,
      words: Schema.NullOr(Words),
      /** The file that someone asked for: it takes a moment, and can't have every value. */
      file: Schema.NullOr(Schema.Literals(["writing", "refused"])),
      /** What the nodes came from when they last went somewhere else. */
      travel: Schema.NullOr(Schema.Struct({ id: Schema.Int, from: Doc })),
      /** The run that goes on, or the last one, unless something changed since. */
      run: Schema.NullOr(Run),
      /** The graph and the code show how far the run is, and not what was chosen before. */
      watched: Schema.Boolean,
      /** What the runs so far made, the last one first. */
      made: Schema.Array(Made),
      /** What was set in the last run that got through, which is what ComfyUI still has. */
      ran: Schema.NullOr(Changes),
      /** Someone left it and came back: what it does by itself at first, it has done. */
      wasLeft: Schema.Boolean
    }),
    message: Message,
    reads: { machine: { owner: Machine, onChange: (_: Chosen) => Message.ChangedMachine() } },
    queries: {
      lacking: {
        query: GetLacking,
        args: ({ model, props, reads }) => {
          const yours = yoursIn(reads.machine)
          return yours === undefined
            ? undefined
            : { address: yours.address, nodes: needsFor(setupOf(props, model.changes).workflow) }
        }
      }
    },
    // What goes on ends when someone leaves the page or loads it again. A run that the page plays can go on from there.
    restore: (model) => ({
      ...model,
      wasLeft: true,
      stepsBack: false,
      file: model.file === "writing" ? null : model.file,
      ...(model.run?.mode === "live" && (model.run.isReal ? { run: null, watched: false } : { run: paused(model.run) }))
    })
  }).make({
    init: ($) => {
      const step = $.set({
        look: whole,
        changes: none,
        drawn: null,
        drawnWith: none,
        undrawn: null,
        arrangement: $.props.doc.arrangement,
        stepsBack: false,
        words: null,
        file: null,
        travel: null,
        run: null,
        watched: false,
        made: [],
        ran: null,
        wasLeft: false
      })
      return step.run(HtmlCommand.waitForPaint(() => Message.Started()))
    },
    update: ($, message) => {
      const { arrangement, changes, look, made, run } = $.model
      const { doc, recipe } = $.props
      const gpu = gpuFor($.reads.machine)
      const yours = yoursIn($.reads.machine)
      /** From how it is drawn to how it is to be, by way of a travel if the nodes are somewhere else then. */
      const show = (next: Doc) => {
        const before = $.model.drawn ?? doc
        return {
          drawn: next === doc ? null : next,
          drawnWith: changes,
          travel:
            before.arrangement === next.arrangement
              ? $.model.travel
              : { id: ($.model.travel?.id ?? 0) + 1, from: before }
        }
      }
      const draw = (next: { readonly changes: Changes; readonly arrangement: Arrangement }) =>
        Reopen.make({ id: recipe.id, ...next }).pipe(
          Command.match({
            onSuccess: (drawn) => Message.Drew({ doc: drawn }),
            onFailure: ({ message: reason }) => Message.FailedDraw({ reason })
          })
        )
      const arrange = (next: Arrangement) =>
        Record.isEmptyRecord(changes) && next === doc.arrangement
          ? $.evolve({ arrangement: next, ...show(doc) }).run(Command.interrupt(Reopen))
          : $.evolve({ arrangement: next, undrawn: null }).run(draw({ changes, arrangement: next }))
      /** Without the run that was there. One that still goes on is stopped with it. */
      const stopped = { run: null, watched: false }
      const set = (next: Changes) => {
        if (Equal.equals(next, changes)) {
          return $.evolve({})
        }
        const step = $.evolve({ ...stopped, changes: next, undrawn: null, words: null, file: null }).run(
          Command.interrupt(RunWorkflow)
        )
        return Record.isEmptyRecord(next) && arrangement === doc.arrangement
          ? step.evolve({ drawn: null, drawnWith: none }).run(Command.interrupt(Reopen))
          : step.run(draw({ changes: next, arrangement }))
      }
      /** Has it run from here on, which only a run that the page plays can from anywhere but its start. */
      const running = (from: Moment) => {
        const { recording, setup } = clockOf($.props, $.model, gpu)
        const plan = planOf({
          page: $.props,
          setup,
          changes,
          recording,
          from,
          gpu,
          at: yours?.address ?? null,
          result: worldOf(doc).result
        })
        return RunWorkflow.make(plan).pipe(
          Command.match({
            onSuccess: (event) => Message.HeardOf({ event }),
            onFailure: (error) => Message.Broke({ error })
          })
        )
      }
      const seesAll = { ...look, chosen: null, moved: null }
      const runIt = () =>
        $.evolve({
          look: seesAll,
          run: begin((run?.id ?? 0) + 1, clockOf($.props, $.model, gpu).recording, yours !== undefined),
          watched: true
        }).run(running(start))
      /** What it makes with what is set is there already: what the workflow came with, or what a run made. */
      const isMade =
        Option.exists(madeWith(made, changes), ({ href }) => href !== null) ||
        (Record.isEmptyRecord(changes) && Option.exists(worldOf(doc).result, ({ href }) => href !== ""))
      /** All of the graph is what someone sees who looks at nothing in it. */
      const isClose =
        !Equal.equals(look, whole) || ($.model.watched && run !== null && run.mode === "still" && isAtEnd(run))
      return Message.match(message, {
        Started: () => {
          if ($.model.wasLeft) {
            const { drawn, drawnWith, undrawn } = $.model
            const isDrawn = Equal.equals(drawnWith, changes) && (drawn ?? doc).arrangement === arrangement
            // A drawing that was on its way when they left never came. One that failed still says so.
            return isDrawn || undrawn !== null ? $.model : $.run(draw({ changes, arrangement }))
          }
          if (options.plays === true) {
            const { recording } = clockOf($.props, $.model, gpu)
            return run === null
              ? $.evolve({ run: { ...begin(1, recording, false), mode: "replay", isMade: true }, watched: true })
              : $.model
          }
          return options.tidies === true && doc.arrangement === "saved" ? arrange("tidy") : $.model
        },
        Looked: ({ look: next }) => {
          const isMoved = next.chosen === look.chosen && next.level === look.level && next.moved !== null
          // Back at all of the graph, someone sees the run that goes on.
          const isBack = run !== null && run.mode !== "still" && Equal.equals(next, whole)
          const step = $.evolve({ look: next, watched: isBack || (isMoved && $.model.watched) })
          return next.chosen?.input === undefined ? step : step.run(WarmUp.make({ id: recipe.id }).pipe(Command.asNoop))
        },
        WentTo: ({ chosen }) => {
          const step = $.evolve({ look: { chosen, level: "", moved: null }, watched: false, words: null })
          return chosen === null ? step : step.run(GoToStatement.make({ node: chosen.node }).pipe(Command.asNoop))
        },
        LeftCard: () => {
          const step = $.evolve({ look: { ...look, chosen: null, moved: null }, watched: false })
          return look.chosen === null
            ? step
            : step.run(FocusStatement.make({ node: look.chosen.node }).pipe(Command.asNoop))
        },
        // What ran somewhere else says nothing of a run here, and another ComfyUI has kept none of it.
        ChangedMachine: () => $.evolve({ ...stopped, ran: null }).run(Command.interrupt(RunWorkflow)),
        RequestedConnect: () => $.run(AskForYours.make({ open: true }).pipe(Command.asNoop)),
        RequestedRun: () => runIt(),
        RequestedStop: () => $.evolve(stopped).run(Command.interrupt(RunWorkflow)),
        RequestedPlay: () => {
          // What a ComfyUI hasn't made can't go on from the middle, and one that raised would raise again there.
          if (run === null || (!run.isMade && (yours !== undefined || brokeAt(run) !== null || isAtEnd(run)))) {
            return runIt()
          }
          const next = resumed({ ...run, broke: null })
          const step = $.evolve({ look: seesAll, run: next, watched: true })
          return next.mode === "live" ? step.run(running(next.moment)) : step
        },
        RequestedPause: () =>
          run === null
            ? $.model
            : run.mode === "live" && run.isReal
              ? $.evolve(stopped).run(Command.interrupt(RunWorkflow))
              : $.evolve({ run: paused(run) }).run(Command.interrupt(RunWorkflow)),
        Reached: ({ isByHand, moment }) => {
          const { recording } = clockOf($.props, $.model, gpu)
          const last = run ?? { ...paused(begin(1, recording, yours !== undefined)), isMade }
          const next = movedTo(last, moment)
          const step = $.evolve({
            run: !isByHand && isAtEnd(next) ? paused(next) : next,
            // One that goes on by itself takes nobody away from what they went to look at meanwhile.
            watched: isByHand || $.model.watched
          })
          // It goes on from there once they let go of it.
          return isByHand && last.mode === "live" ? step.run(Command.interrupt(RunWorkflow)) : step
        },
        LetGo: ({ moment }) =>
          run === null || run.mode === "still"
            ? $.model
            : run.mode === "live"
              ? $.evolve({ run: movedTo(run, moment) }).run(running(moment))
              : isAtEnd(run)
                ? $.evolve({ run: paused(run) })
                : $.model,
        HeardOf: ({ event }) => {
          // The last of what one says that has been stopped can still be on its way.
          if (run === null || run.mode !== "live") {
            return $.model
          }
          const next = heard(run, event)
          const step = $.evolve({ run: next })
          // What someone else made with the same values is no picture of this run.
          const before = Option.getOrElse(
            Option.filter(madeWith(made, changes), ({ by }) => by === next.by),
            (): Made => ({ changes, href: null, by: next.by, took: null, kept: 0, file: null })
          )
          const others = Array.filter(made, (each) => each !== before)
          return Heard.guards.Executed(event) && event.file !== undefined
            ? step.evolve({ made: [{ ...before, href: event.href ?? null, file: event.file, took: null }, ...others] })
            : Heard.guards.Succeeded(event)
              ? step.evolve({
                  ran: changes,
                  made: [{ ...before, took: event.at ?? null, kept: run.recording.kept.length }, ...others]
                })
              : step
        },
        Broke: ({ error }) => (run === null || run.mode !== "live" ? $.model : $.evolve({ run: broken(run, error) })),
        SetValue: ({ keys, value }) => set(withValue(changes, workflowOf(doc), keys, value)),
        SteppedValue: ({ by, of }) => {
          const at = { chosen: { node: of.node, input: of.key }, doc: $.model.drawn ?? doc }
          return Option.match(aboutOf($.props, at, changes, gpu), {
            onNone: () => $.model,
            onSome: ({ keys, setting, value }) => {
              const next = Option.flatMap(value, (from) => stepped(from, by, Option.getOrUndefined(setting)))
              return Option.match(next, {
                onNone: () => $.model,
                onSome: (to) => set(withValue(changes, workflowOf(doc), keys, to))
              })
            }
          })
        },
        SetValues: ({ values }) =>
          set(
            Array.reduce(values, changes, (all, { of, value }) =>
              withValue(all, workflowOf(doc), together(worldOf(doc), { node: of.node, input: of.key }), value)
            )
          ),
        ResetValue: ({ keys }) =>
          // The button is gone, and with it the focus.
          set(without(changes, keys)).run(HtmlCommand.focus(CardRef, () => Component.noop, { preventScroll: true })),
        ResetAll: () => set(none),
        RequestedSeed: ({ keys }) =>
          $.run(RollSeed.make().pipe(Command.map((value) => Message.SetValue({ keys, value })))),
        PickedArrangement: ({ arrangement: next }) =>
          next === arrangement
            ? $.model
            : $.model.stepsBack
              ? $.evolve({ arrangement: next })
              : isClose
                ? $.evolve({
                    look: whole,
                    watched: $.model.watched && run !== null && run.mode !== "still",
                    arrangement: next,
                    stepsBack: true,
                    undrawn: null
                  }).run(StepBack.make().pipe(Command.map(() => Message.SteppedBack())))
                : arrange(next),
        SteppedBack: () => {
          const step = arrangement === ($.model.drawn ?? doc).arrangement ? $.evolve({}) : arrange(arrangement)
          return step.evolve({ stepsBack: false })
        },
        RequestedFile: () =>
          $.evolve({ file: "writing" }).run(
            WriteFile.make({ id: recipe.id, changes, arrangement }).pipe(
              Command.match({
                onSuccess: (editor) => Message.WroteFile({ editor }),
                onFailure: () => Message.FailedToWrite()
              })
            )
          ),
        WroteFile: ({ editor }) =>
          $.evolve({ file: null }).run(
            SaveFile.make(fileOf({ id: recipe.id, file: $.props.opened?.file, changes, arrangement }, editor))
          ),
        FailedToWrite: () => $.evolve({ file: "refused" }),
        PointedAtWords: ({ words }) => $.evolve({ words }),
        LeftWords: () => $.evolve({ words: null }),
        Drew: ({ doc: next }) =>
          ($.model.drawn ?? doc).arrangement === next.arrangement
            ? $.evolve(show(next))
            : $.run(WaitForPage.make().pipe(Command.map(() => Message.Departed({ doc: next })))),
        Departed: ({ doc: next }) => (next.arrangement === arrangement ? $.evolve(show(next)) : $.model),
        // It stays as it is drawn, and the switch says so.
        FailedDraw: ({ reason }) => $.evolve({ arrangement: ($.model.drawn ?? doc).arrangement, undrawn: reason }),
        RequestedDraw: () => $.evolve({ undrawn: null }).run(draw({ changes, arrangement }))
      })
    },
    view: (h, model) => {
      const { arrangement, changes, drawn, file, look, made, ran, run, travel, undrawn, watched, words } = model
      const { doc: own, near, recipe } = h.props
      const doc = drawn ?? own
      const gpu = gpuFor(h.reads.machine)
      const yours = yoursIn(h.reads.machine)
      const { recording, setup } = clockOf(h.props, model, gpu)
      const { cost } = setup
      const about = aboutOf(h.props, { chosen: look.chosen, doc }, changes, gpu)
      const lacking =
        yours !== undefined && AsyncResult.isSuccess(h.queries.lacking) ? h.queries.lacking.value : undefined
      const findings = remarksOf(h.props, doc, setup)
      const all = allFindings(findings, lacking)
      const mode = run?.mode ?? "still"
      const latest = madeWith(made, changes)
      const picture = Option.getOrUndefined(Option.flatMap(latest, ({ href }) => Option.fromNullOr(href)))
      const isStale = !Record.isEmptyRecord(changes) && picture === undefined
      const result = Option.getOrNull(worldOf(doc).result)
      const madeHref = picture ?? result?.href ?? ""
      const bench: Bench = {
        page: h.props,
        changes,
        doc,
        setup,
        cost,
        findings,
        gpu,
        yours,
        lacking,
        mode,
        again:
          ran === null || recording.kept.length === 0
            ? undefined
            : { nodes: recording.spans.length, of: Record.size(setup.workflow), seconds: recording.seconds },
        isChanged: isStale,
        made: Option.getOrUndefined(latest),
        took: Option.getOrUndefined(
          Option.flatMap(latest, ({ kept, took }) =>
            yours === undefined || kept > 0 ? Option.none() : Option.fromNullOr(took)
          )
        ),
        // A picture of a run that had other values isn't this workflow's.
        result: result === null || isStale || madeHref === "" ? null : { node: result.node, href: madeHref }
      }
      const trouble =
        undrawn !== null &&
        Notice(h, {
          weight: "wrong",
          title: "The code and the graph are as they were",
          words: undrawn,
          actions: [Button(h, { look: "outline", small: true, onPress: Message.RequestedDraw() }).children("Try again")]
        }).attr("role", "alert")
      return Viewer(h, {
        props: {
          title: recipe.title,
          doc,
          look,
          yours: changes,
          turn: watched && run !== null ? shownOf(run) : undefined,
          isPlaying: mode !== "still",
          // Until there is a new one, it is the last one.
          picture:
            picture ??
            Array.head(made).pipe(
              Option.flatMapNullishOr(({ href }) => href),
              Option.getOrUndefined
            ),
          isStale,
          travel: travel ?? undefined,
          arrangement,
          isArranging: arrangement !== doc.arrangement,
          file: file ?? undefined,
          words: words ?? undefined,
          odd: oddIn(all)
        },
        onEmit: {
          Looked: ({ look: next }) => Message.Looked({ look: next }),
          RequestedReset: () => Message.ResetAll(),
          RequestedRun: () => Message.RequestedRun(),
          RequestedArrangement: ({ arrangement: next }) => Message.PickedArrangement({ arrangement: next }),
          RequestedFile: () => Message.RequestedFile(),
          RequestedSteps: ({ by, of }) => Message.SteppedValue({ by, of })
        },
        slots: {
          // It goes where someone set a value, if that is open.
          lead: [
            options.lead(h, bench),
            Option.isNone(about) && trouble,
            Aloud(h, sayingOf({ run, changes, ran, made: latest }))
          ],
          help:
            run?.broke === undefined || run.broke === null
              ? null
              : Broken(h, { broke: run.broke, near, recipe, gpu, yours }),
          after: options.after?.(h, bench),
          card: Option.getOrNull(
            Option.map(about, ({ keys, ...rest }) =>
              ValueCard(
                h,
                { ...rest, trouble, remarks: remarksOn(all, keys) },
                {
                  onSet: (value) => Message.SetValue({ keys, value }),
                  onSetAll: (values) => ask.setAll(values),
                  onReset: Message.ResetValue({ keys }),
                  onRoll: Message.RequestedSeed({ keys }),
                  onLeave: Message.LeftCard(),
                  onGo: (node) => ask.look({ node })
                }
              )
            )
          ),
          strip: Strip(h, {
            key: `run-${run?.id ?? 0}`,
            props: {
              recording,
              rate: run !== null ? paceOf(run) : yours === undefined ? rateOf(recording) : 1,
              names: namesOf(doc),
              mode,
              isFixed: mode === "live" && run?.isReal === true,
              now: run?.moment ?? endOf(recording),
              waits: waitOf(run, setup.takes),
              broke: run !== null && run.broke !== null
            },
            onEmit: {
              RequestedPlay: () => Message.RequestedPlay(),
              RequestedPause: () => Message.RequestedPause(),
              Reached: ({ isByHand, moment }) => Message.Reached({ moment, isByHand }),
              LetGo: ({ moment }) => Message.LetGo({ moment })
            }
          }),
          machine: MachineChoice(h, { key: "machine", props: { look: "button" } })
        }
      })
    }
  })

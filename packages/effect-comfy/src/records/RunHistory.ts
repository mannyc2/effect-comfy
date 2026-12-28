/**
 * Tells from someone's runs why one of them failed and what would make it work
 * (`trouble`), why it took so long (`slow`), what about it is unusual (`unusual`),
 * and which others are the same but for one setting (`twins`).
 *
 * All of it is drawn from the other runs. If guidance 11 was too much for a
 * sampler, it knows that because the most similar run worked at 7. About settings and
 * nodes in general it knows only what the names of ComfyUI's own ones tell, such as
 * that a prompt takes no memory. So a first run can't be explained, each reason is a
 * guess, and where the runs leave it open, it says so.
 *
 * It compares runs of the same workflow: those that share at least two thirds of their
 * nodes, and whose texts were hidden with the same `key`. Why a run failed or took long
 * is only read from runs on the same ComfyUI and GPU. It never knows the text of a
 * prompt, only whether two are the same.
 *
 * `RunWords` says all this in English.
 *
 * @since 0.0.13
 */
import { Array, Option, Record, Schema, String } from "effect"
import { isLink } from "../internal/apiGraph.ts"
import { twinsOf, unusualOf } from "./internal/apart.ts"
import { type Facts, isCounted, readAll, type Runs } from "./internal/facts.ts"
import { slownessOf } from "./internal/slowness.ts"
import { lacksClass, troubleOf } from "./internal/troubles.ts"
import { textOf } from "./internal/values.ts"
import { Problem, RunId, type RunRecord } from "./RunRecord.ts"

// -----------------------------------------------------------------------------
// Differences
// -----------------------------------------------------------------------------

/**
 * A node of a recorded workflow.
 *
 * @since 0.0.13
 * @category models
 */
export const NodeRef = Schema.Struct({ node: Schema.String, classType: Schema.String })

/**
 * @since 0.0.13
 * @category models
 */
export type NodeRef = typeof NodeRef.Type

/**
 * A node of a recorded workflow, and the `helpers` that are only there for it: the
 * loader of an upscaler's model, or the picture that a ControlNet goes by. A LoRA or a
 * ControlNet has the file it loads as its `model`, unless it loads several.
 *
 * @since 0.0.13
 * @category models
 */
export const NodeWithHelpers = Schema.Struct({
  ...NodeRef.fields,
  model: Schema.optional(Schema.String),
  helpers: Schema.Array(NodeRef)
})

/**
 * @since 0.0.13
 * @category models
 */
export type NodeWithHelpers = typeof NodeWithHelpers.Type

/**
 * An input that two runs gave different values. `own` is the value in the run you
 * asked about, `other` the value in the run that it is compared with. One is absent
 * when that run's node did not have the input, and a link, `[nodeId, outputSlot]`,
 * when another node fed it. A row of a LoRA list that is switched off counts as absent.
 * Nodes that both runs have go by their ids in the run you asked about. The value of a node that only holds one for others, such as a
 * `PrimitiveInt`, counts as that of the input it feeds.
 *
 * @since 0.0.13
 * @category models
 */
export const InputDifference = Schema.Struct({
  input: Schema.String,
  own: Schema.optional(Schema.Json),
  other: Schema.optional(Schema.Json)
})

/**
 * @since 0.0.13
 * @category models
 */
export type InputDifference = typeof InputDifference.Type

/**
 * One thing that two runs of a workflow did differently.
 *
 * - `Inputs`: an input has another value. A width and its height are one
 *   difference, and so is the same change in several nodes.
 * - `Nodes`: only one of the runs has these nodes, or it has its `own` where the
 *   other has the `other` ones. They are in the order in which something goes
 *   through them, such as the loader of another model and then a LoRA for it. What
 *   can be left out by itself is a difference of its own: a LoRA and a second sampler
 *   that uses it are two. `readers` are the inputs that the nodes feed, each with its
 *   link in both runs. It is empty when nothing reads from them, as from a second
 *   `SaveImage`.
 *
 * Another seed doesn't count. Another name for the files does only when it can be why
 * a node failed.
 *
 * @since 0.0.13
 * @category models
 */
export const Difference = Schema.TaggedUnion({
  Inputs: { nodes: Schema.NonEmptyArray(NodeRef), inputs: Schema.NonEmptyArray(InputDifference) },
  Nodes: {
    own: Schema.Array(NodeWithHelpers),
    other: Schema.Array(NodeWithHelpers),
    readers: Schema.Array(Schema.Struct({ ...NodeRef.fields, inputs: Schema.NonEmptyArray(InputDifference) }))
  }
})

/**
 * @since 0.0.13
 * @category models
 */
export type Difference = typeof Difference.Type

/**
 * Inputs to set, by node and name. `ApiWorkflow.patch` applies it to the workflow
 * that was sent: a record's own has its texts hidden. A node that is left out stays
 * in the workflow, with nothing reading from it, and ComfyUI doesn't run it.
 *
 * @since 0.0.13
 * @category models
 */
export const Patch = Schema.Record(Schema.String, Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Json) }))

/**
 * @since 0.0.13
 * @category models
 */
export type Patch = typeof Patch.Type

// -----------------------------------------------------------------------------
// Troubles
// -----------------------------------------------------------------------------

/**
 * What went wrong with a run.
 *
 * - `Black`: it succeeded, and what it gave is black.
 * - `OutOfMemory`: a node needed more memory than there was.
 * - `Failed`: a node raised another error.
 * - `Refused`: ComfyUI did not take the workflow, or one of this library's checks
 *   did not. `value` is what the run gave the input that a problem is about. What is
 *   wrong with a node that only holds a value is told of the inputs that it feeds.
 * - `NotQueued`: ComfyUI never said that it got this, so most likely it didn't.
 *   `mayBeThere`: your program chose the prompt's id, so ComfyUI may have it from an
 *   earlier try.
 * - `Dropped`: ComfyUI no longer knows it. Someone took it out of the queue, or ComfyUI
 *   was restarted, or it finished before that.
 * - `Lost`: contact was lost once ComfyUI had it, or may have had it. The run may have
 *   finished, and it may still go on.
 *
 * @since 0.0.13
 * @category models
 */
export const What = Schema.TaggedUnion({
  Black: {},
  OutOfMemory: { node: Schema.optional(Schema.String), classType: Schema.optional(Schema.String) },
  Failed: {
    node: Schema.optional(Schema.String),
    classType: Schema.optional(Schema.String),
    exceptionType: Schema.optional(Schema.String),
    message: Schema.String
  },
  Refused: {
    error: Schema.String,
    problems: Schema.Array(Schema.Struct({ ...Problem.fields, value: Schema.optional(Schema.Json) }))
  },
  NotQueued: {
    error: Schema.String,
    status: Schema.optional(Schema.Int),
    mayBeThere: Schema.Boolean
  },
  Dropped: {},
  Lost: { error: Schema.String, status: Schema.optional(Schema.Int) }
})

/**
 * @since 0.0.13
 * @category models
 */
export type What = typeof What.Type

/**
 * Why it went wrong, as far as the runs that worked tell. `like` is the most similar
 * of them.
 *
 * - `Setting`: most likely for these `differences`, or for certain when ComfyUI
 *   refused them. Every run that worked had something else there.
 * - `Unclear`: for one of these `differences`, or for several together.
 * - `NotSettings`: most likely not for its settings, since none of the
 *   `differences` can be the reason. There are none when the other run had the same
 *   settings, up to the node that failed.
 * - `Surroundings`: for something around the run: the `disk` is full, something on
 *   the `network` did not answer, or ComfyUI has no `access` to a file.
 * - `Unknown`: no run that worked says anything about it. With `isGpuUnknown` none can:
 *   the record doesn't say which GPU it ran on, so nobody knows which runs to compare it
 *   with. `RunRecorder.record` finds that out when it is given `comfy`.
 *
 * @since 0.0.13
 * @category models
 */
export const Why = Schema.TaggedUnion({
  Setting: { like: RunId, differences: Schema.NonEmptyArray(Difference) },
  Unclear: { like: RunId, differences: Schema.NonEmptyArray(Difference) },
  NotSettings: { like: RunId, isSameSeed: Schema.Boolean, differences: Schema.Array(Difference) },
  Surroundings: { what: Schema.Literals(["disk", "network", "access"]) },
  Unknown: { isGpuUnknown: Schema.optional(Schema.Boolean) }
})

/**
 * @since 0.0.13
 * @category models
 */
export type Why = typeof Why.Type

/**
 * What to do so that a run works.
 *
 * - `Again`: the same once more.
 * - `LeaveOut`: do without these `nodes`, which ran out of memory. All that they did
 *   was work on a picture that was finished before.
 * - `Change`: make these `changes`, each from its own value to the other. The run
 *   `because` worked with them.
 *
 * `patch` makes the workflow so. It also sets the other inputs that have their value
 * from the same node, such as a `PrimitiveInt`. Ask for the same outputs as the run
 * did, if it was only for some of them. `done` is a run that made exactly this already,
 * with the same seed, even if something else failed in it later on: show what it gave
 * instead of running the patch.
 *
 * What another run may be making already, or may have made with nobody there to see, is
 * not among the fixes, since it would be made twice: a trouble's `open` is that run.
 * Neither is what was tried already, and went wrong in the same way.
 *
 * @since 0.0.13
 * @category models
 */
export const Fix = Schema.TaggedUnion({
  Again: { patch: Patch, done: Schema.optional(RunId) },
  LeaveOut: { nodes: Schema.NonEmptyArray(NodeWithHelpers), patch: Patch, done: Schema.optional(RunId) },
  Change: {
    changes: Schema.NonEmptyArray(Difference),
    patch: Patch,
    because: RunId,
    done: Schema.optional(RunId)
  }
})

/**
 * @since 0.0.13
 * @category models
 */
export type Fix = typeof Fix.Type

/**
 * A run that did not give what was asked for, why, and what would help, the surest
 * first. `open` is another run that keeps something else from being among the `fixes`,
 * since it may be making that, or may have made it.
 *
 * @since 0.0.13
 * @category models
 */
export const Trouble = Schema.Struct({
  run: RunId,
  what: What,
  why: Why,
  fixes: Schema.Array(Fix),
  open: Schema.optional(RunId)
})

/**
 * @since 0.0.13
 * @category models
 */
export type Trouble = typeof Trouble.Type

// -----------------------------------------------------------------------------
// Slow runs
// -----------------------------------------------------------------------------

/**
 * How long a node took, and what it usually takes, in milliseconds. A model that
 * it had to load first is not in there.
 *
 * @since 0.0.13
 * @category models
 */
export const NodeTime = Schema.Struct({ ...NodeRef.fields, ms: Schema.Finite, usual: Schema.Finite })

/**
 * @since 0.0.13
 * @category models
 */
export type NodeTime = typeof NodeTime.Type

/**
 * What a slow run took longer for.
 *
 * - `Loading`: loading models took `ms`, where it usually takes `usual`. `after` is
 *   the run before, if it used other models, so that these had to be loaded again.
 * - `Anew`: these `nodes` had to run, whose results are usually there from an
 *   earlier run. `because` is what changed. Nothing did when ComfyUI had only
 *   dropped them.
 * - `More`: these `nodes` had more to do, or were not there to run in the others,
 *   `because` of these differences.
 * - `Busy`: each step of these `nodes` took much longer than the settings explain.
 *   Their times are those of one step. Something else used the GPU, most likely.
 * - `Longer`: this one of the `nodes` took longer, `maybe` because of these
 *   differences, of which it is not known what they do to the time. If there are none,
 *   nothing shows why.
 *
 * @since 0.0.13
 * @category models
 */
export const Reason = Schema.TaggedUnion({
  Loading: { ms: Schema.Finite, usual: Schema.Finite, after: Schema.optional(RunId) },
  Anew: { nodes: Schema.NonEmptyArray(NodeTime), because: Schema.Array(Difference) },
  More: { nodes: Schema.NonEmptyArray(NodeTime), because: Schema.NonEmptyArray(Difference) },
  Busy: { nodes: Schema.NonEmptyArray(NodeTime) },
  Longer: { nodes: Schema.NonEmptyArray(NodeTime), maybe: Schema.Array(Difference) }
})

/**
 * @since 0.0.13
 * @category models
 */
export type Reason = typeof Reason.Type

/**
 * A run that worked, and took much longer than the runs like it.
 *
 * - `ms`: how long it took once it was its turn, in milliseconds.
 * - `like`, `usual`: the run that took as long as is usual, and how long that was.
 * - `reasons`: where the difference went, the largest part first. There are none
 *   when no part of it stands out.
 *
 * @since 0.0.13
 * @category models
 */
export const Slow = Schema.Struct({
  run: RunId,
  like: RunId,
  ms: Schema.Finite,
  usual: Schema.Finite,
  reasons: Schema.Array(Reason)
})

/**
 * @since 0.0.13
 * @category models
 */
export type Slow = typeof Slow.Type

// -----------------------------------------------------------------------------
// What is particular
// -----------------------------------------------------------------------------

/**
 * What a run did differently from most: `count` of the `among` runs that it is
 * compared with did it in the `other` way of the `difference`. `patch` makes its
 * workflow do so too, when a patch can.
 *
 * @since 0.0.13
 * @category models
 */
export const Unusual = Schema.Struct({
  difference: Difference,
  count: Schema.Int,
  among: Schema.Int,
  patch: Schema.optional(Patch)
})

/**
 * @since 0.0.13
 * @category models
 */
export type Unusual = typeof Unusual.Type

/**
 * A run with the same seed that did one thing differently, so that its result shows
 * what that one thing does.
 *
 * @since 0.0.13
 * @category models
 */
export const Twin = Schema.Struct({ run: RunId, difference: Difference })

/**
 * @since 0.0.13
 * @category models
 */
export type Twin = typeof Twin.Type

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

/**
 * Runs, read so that each can be held against the others.
 *
 * @since 0.0.13
 * @category models
 */
export interface RunHistory {
  /** @internal */
  readonly runs: Runs
}

/**
 * Reads the runs that the other functions compare, in any order. Leave none out
 * that may still be going on, or what it is making can be offered to be made again.
 *
 * `isBlack` says of a run whether a picture that it saved came out black, which
 * ComfyUI does not notice and a record can't tell. One that succeeded counts as
 * failed then. It is asked about runs that failed or were interrupted too, since
 * those can have saved one before that.
 *
 * **Example** (Reading the last 500 runs)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { RunHistory, RunRecords } from "effect-comfy/records"
 *
 * const history = Effect.gen(function* () {
 *   const records = yield* RunRecords.RunRecords
 *   const recent = yield* records.recent(500)
 *   return RunHistory.make(Array.getSuccesses(Array.map(recent, ({ record }) => record)))
 * })
 * ```
 *
 * @since 0.0.13
 * @category constructors
 */
export const make = (
  runs: ReadonlyArray<RunRecord>,
  { isBlack = () => false }: { readonly isBlack?: ((run: RunRecord) => boolean) | undefined } = {}
): RunHistory => ({ runs: readAll(runs, isBlack) })

const factsOf = ({ runs }: RunHistory, id: RunId): Option.Option<Facts> => Option.fromUndefinedOr(runs.byId.get(id))

/**
 * What went wrong with a run. None when nothing did: it succeeded, someone stopped
 * it, or `history` does not have it. Also none when its record has no end, since it still
 * goes on or its program was killed: `RunRecord.statusOf` tells which. And none when it
 * lost contact but a later run saw how it ended: ask about that run.
 *
 * **Example** (Why a picture came out black, and what to change)
 *
 * ```ts import.meta.vitest
 * import { DateTime, Option } from "effect"
 * import { RunHistory, RunRecord } from "effect-comfy/records"
 *
 * const run = (id: string, cfg: number): RunRecord.RunRecord => ({
 *   version: 1,
 *   id: RunRecord.RunId.make(id),
 *   startedAt: DateTime.makeUnsafe(0),
 *   writtenAt: DateTime.makeUnsafe(0),
 *   key: "3f2a9c01",
 *   server: { devices: [{ name: "cuda:0", vramTotal: 24e9 }] },
 *   workflow: { "3": { class_type: "KSampler", inputs: { seed: 1, cfg } } },
 *   outcome: { _tag: "Succeeded", files: 1 },
 *   cached: ["3"],
 *   nodes: {},
 *   turns: []
 * })
 * const black = run("20260314-151202118-77aa01", 11)
 * const history = RunHistory.make([run("20260314-150926535-5f0c1a", 7), black], { isBlack: ({ id }) => id === black.id })
 * const { fixes, why } = Option.getOrThrow(RunHistory.trouble(history, black.id))
 *
 * why._tag // => "Setting"
 * fixes[0]?.patch // => { "3": { inputs: { cfg: 7 } } }
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const trouble = (history: RunHistory, id: RunId): Option.Option<Trouble> =>
  Option.flatMap(factsOf(history, id), (own) => troubleOf(history.runs, own))

const classesOf = (nodes: ReadonlyArray<NodeRef & Partial<NodeWithHelpers>>): unknown =>
  Array.map(nodes, ({ classType, model = "" }) => [classType, model])

const valuesOf = (inputs: ReadonlyArray<InputDifference>): unknown =>
  Array.map(inputs, ({ input, other, own }) => [
    input,
    ...Array.map([own, other], (value) => (isLink(value) ? "a link" : (value ?? "nothing")))
  ])

// Differences without the ids of nodes, which can be other ones in each run.
const withoutIds = (differences: ReadonlyArray<Difference>): unknown =>
  Array.map(differences, (difference) =>
    Difference.match(difference, {
      Inputs: ({ inputs, nodes }) => [classesOf(nodes), valuesOf(inputs)],
      Nodes: ({ other, own, readers }) => [classesOf(own), classesOf(other), classesOf(readers)]
    })
  )

// What it says of two runs is the same when only the text of a prompt differs in it.
const saying = (value: unknown): string => String.replaceAll(textOf(value), /~[0-9a-f]{12}/g, "~")

// That ComfyUI lacks a node says all, also when a run did without that node.
const isLackingNodes = (what: What): boolean =>
  What.guards.Refused(what) && Array.every(what.problems, ({ code }) => Array.contains(lacksClass, code))

// What the troubles of one kind have in common. How much memory was asked for is not.
const kindOf = ({ fixes, open, what, why }: Trouble): string =>
  saying([
    open !== undefined,
    What.match(what, {
      Black: (each) => each,
      Dropped: (each) => each,
      Failed: ({ _tag, classType, exceptionType, message }) => [
        _tag,
        classType,
        exceptionType,
        String.replaceAll(message, /\d[\d.]*/g, "#")
      ],
      Lost: (each) => each,
      NotQueued: (each) => each,
      OutOfMemory: ({ _tag, classType }) => [_tag, classType],
      Refused: ({ _tag, error, problems }) => [
        _tag,
        error,
        Array.map(problems, ({ classType, code, input, value }) => [code, classType, input, value])
      ]
    }),
    Why.match(why, {
      NotSettings: ({ _tag }) => _tag,
      Setting: ({ _tag, differences }) =>
        isLackingNodes(what) ? { _tag: "Unknown" } : [_tag, withoutIds(differences)],
      Surroundings: (each) => each,
      Unclear: ({ _tag, differences }) => [_tag, withoutIds(differences)],
      Unknown: (each) => each
    }),
    Array.map(fixes, (fix) =>
      Fix.match(fix, {
        Again: ({ _tag }) => _tag,
        Change: ({ _tag, changes }) => [_tag, withoutIds(changes)],
        LeaveOut: ({ _tag, nodes }) => [_tag, classesOf(nodes)]
      })
    )
  ])

/**
 * All that went wrong, the newest first. Runs that failed for the same reason, and
 * that the same would help, are together. Several runs of one prompt count once.
 *
 * Whether a fix is `done`, and which run is `open`, is said of each one: what helped the
 * first was not made for the others yet.
 *
 * **Example** (Saying what went wrong)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunHistory, RunWords } from "effect-comfy/records"
 *
 * // Such as "3 runs ran out of memory. It happened in the upscaler. A run without the upscaler worked."
 * const report = (history: RunHistory.RunHistory) =>
 *   Array.map(RunHistory.troubles(history), (same) => {
 *     const which = same.length === 1 ? "A run" : `${same.length} runs`
 *     return `${which} ${RunWords.what(same[0])}. ${RunWords.why(same[0])}`
 *   })
 *
 * report(RunHistory.make([])) // => []
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const troubles = ({ runs }: RunHistory): ReadonlyArray<Array.NonEmptyReadonlyArray<Trouble>> => {
  const byPrompt = new Map<RunId, Trouble>()
  for (const own of runs.byId.values()) {
    const found = isCounted(own) || !byPrompt.has(own.counted) ? troubleOf(runs, own) : Option.none()
    if (Option.isSome(found)) {
      // That of the run that counts takes the place of a newer one, and comes in its own turn.
      byPrompt.delete(own.counted)
      byPrompt.set(own.counted, found.value)
    }
  }
  return Record.values(Array.groupBy(byPrompt.values(), (each) => kindOf(each)))
}

/**
 * What a run did differently from more than half of the similar runs that worked, the
 * most unusual first. There have to be three of those at least. Several runs of one
 * prompt count once.
 *
 * Its settings are compared with the runs that used the same models, once there are
 * three of them: 4 steps are unusual for one model and the only right number for
 * another.
 *
 * **Example** (What sets a run apart)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunHistory, RunRecord, RunWords } from "effect-comfy/records"
 *
 * // Such as "guidance 11 instead of 7, unlike 5 of 6 others"
 * const particular = (history: RunHistory.RunHistory, id: RunRecord.RunId) =>
 *   Array.map(
 *     RunHistory.unusual(history, id),
 *     ({ among, count, difference }) => `${RunWords.instead(difference)}, unlike ${count} of ${among} others`
 *   )
 *
 * particular(RunHistory.make([]), RunRecord.RunId.make("20260314-150926535-5f0c1a")) // => []
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const unusual = (history: RunHistory, id: RunId): ReadonlyArray<Unusual> =>
  Option.match(factsOf(history, id), { onNone: () => [], onSome: (own) => unusualOf(history.runs, own) })

/**
 * The runs that worked with the same seed as this one and one thing different, the
 * newest first. Several runs of one prompt count once.
 *
 * **Example** (Seeing what one setting does)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunHistory, RunRecord, RunWords } from "effect-comfy/records"
 *
 * // Such as "With the same seed, but guidance 7"
 * const beside = (history: RunHistory.RunHistory, id: RunRecord.RunId) =>
 *   Array.map(RunHistory.twins(history, id), ({ difference }) => `With the same seed, but ${RunWords.other(difference)}`)
 *
 * beside(RunHistory.make([]), RunRecord.RunId.make("20260314-150926535-5f0c1a")) // => []
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const twins = (history: RunHistory, id: RunId): ReadonlyArray<Twin> =>
  Option.match(factsOf(history, id), { onNone: () => [], onSome: (own) => twinsOf(history.runs, own) })

/**
 * Why a run took so long, going by the similar ones. None unless it worked and took at
 * least 1.5 times as long as usual, and at least two seconds longer.
 *
 * Usual is the middle one of the runs that used the same models and ran the longest of
 * its samplers too, or of its nodes when it has no sampler. There have to be three of
 * them at least, or nobody can tell, which gives none too. If three of those had the same
 * work, it is the middle one of them. What a run waited in ComfyUI's queue does not count.
 *
 * **Example** (A run that had to load its model first)
 *
 * ```ts import.meta.vitest
 * import { Array, DateTime, Option } from "effect"
 * import { RunHistory, RunRecord } from "effect-comfy/records"
 *
 * const run = (second: number, firstStepMs: number): RunRecord.RunRecord => ({
 *   version: 1,
 *   id: RunRecord.RunId.make(`20260314-1509${second}000-5f0c1a`),
 *   startedAt: DateTime.makeUnsafe(0),
 *   writtenAt: DateTime.makeUnsafe(0),
 *   key: "3f2a9c01",
 *   server: { devices: [{ name: "cuda:0", vramTotal: 24e9 }] },
 *   workflow: { "3": { class_type: "KSampler", inputs: { seed: second, steps: 21 } } },
 *   queued: 0,
 *   running: 0,
 *   ended: firstStepMs + 5000,
 *   outcome: { _tag: "Succeeded", files: 1 },
 *   cached: [],
 *   nodes: { "3": { ms: firstStepMs + 5000, turns: 1, steps: 21, firstStepMs, timedSteps: 20, timedMs: 5000 } },
 *   turns: []
 * })
 * const first = run(10, 6250)
 * const history = RunHistory.make([first, ...Array.map([20, 30, 40], (second) => run(second, 250))])
 * const { ms, reasons, usual } = Option.getOrThrow(RunHistory.slow(history, first.id))
 *
 * ms // => 11250
 * usual // => 5250
 * reasons[0]?._tag // => "Loading"
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const slow = (history: RunHistory, id: RunId): Option.Option<Slow> =>
  Option.flatMap(factsOf(history, id), (own) => slownessOf(history.runs, own))

// What slow runs have in common. How long exactly they took is not.
const slowKindOf = ({ reasons }: Slow): string =>
  saying(
    Array.map(Array.take(reasons, 1), (reason) =>
      Reason.match(reason, {
        Anew: ({ _tag, because, nodes }) => [_tag, classesOf(nodes), withoutIds(because)],
        Busy: ({ _tag }) => [_tag],
        Loading: ({ _tag, after }) => [_tag, after !== undefined],
        Longer: ({ _tag, maybe, nodes }) => [_tag, classesOf(nodes), withoutIds(maybe)],
        More: ({ _tag, because }) => [_tag, withoutIds(because)]
      })
    )
  )

/**
 * All that took long, the newest first. Runs with the same main reason are together.
 *
 * **Example** (Saying what took long)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunHistory, RunWords } from "effect-comfy/records"
 *
 * // Such as "One took 17 seconds instead of the usual 10. Loading the model took 6 seconds."
 * const report = (history: RunHistory.RunHistory) =>
 *   Array.map(RunHistory.slowRuns(history), ([run]) => `One ${RunWords.took(run)}. ${RunWords.whySlow(run)}`)
 *
 * report(RunHistory.make([])) // => []
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const slowRuns = ({ runs }: RunHistory): ReadonlyArray<Array.NonEmptyReadonlyArray<Slow>> =>
  Record.values(
    Array.groupBy(
      Array.flatMap(Array.fromIterable(runs.byId.values()), (own) => Option.toArray(slownessOf(runs, own))),
      (each) => slowKindOf(each)
    )
  )

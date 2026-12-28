/**
 * What someone's runs tell about one of them: why it failed and what would make
 * it work (`trouble`), why it took so long (`slow`), what about it is unusual
 * (`unusual`), and which others are the same but for one setting (`twins`).
 *
 * All of it is drawn from the other runs. That guidance 11 was too much for a
 * sampler shows in the run most like it, which was fine at 7. Of what a setting or
 * a node does in general, this module only knows what the names say that ComfyUI's
 * own go by: a prompt takes no memory, and fewer steps take no more time. So a first
 * run can't be explained, and each reason is a guess: the fewer settings differ, the
 * better. Where the runs leave it open, it says so.
 *
 * A run is compared with those of the same workflow, whose texts were hidden with
 * the same `key`. At least two thirds of the nodes of either are in both. Which
 * those are shows in how they are linked, and in their ids unless those were given
 * anew. Why a run failed or took long is only read from runs on the same ComfyUI
 * and GPU. What a record hides stays hidden, so of a prompt only that it is another
 * one is known.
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
import { troubleOf } from "./internal/troubles.ts"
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
 * loader of an upscaler's model, or the picture that a ControlNet goes by.
 *
 * @since 0.0.13
 * @category models
 */
export const NodeWithHelpers = Schema.Struct({ ...NodeRef.fields, helpers: Schema.Array(NodeRef) })

/**
 * @since 0.0.13
 * @category models
 */
export type NodeWithHelpers = typeof NodeWithHelpers.Type

/**
 * An input that two runs gave different values: the run in question its `own`,
 * and the run it is compared with the `other`. Each is absent when that run's
 * node did not have the input, and a link, `[nodeId, outputSlot]`, when another
 * node fed it. A node that both runs have goes by its id in the run in question. The
 * value of a node that only holds one for others, such as a `PrimitiveInt`, counts
 * as that of the input it feeds.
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
 *   that uses it are two. `readers` are the inputs that the
 *   nodes feed, each with its link in both runs. There are none when the nodes only
 *   give another result.
 *
 * Seeds are no difference. What the files are called is one only when it can be
 * why a node failed.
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
 * - `NotQueued`: it went wrong before ComfyUI said that it had the workflow, which
 *   it most likely never got from this run. `open` is another run that may have made
 *   the same, or may still be making it: nobody knows how the prompt of that one ended,
 *   or whether it was for this. It can be of the same prompt, sent before under its id.
 *   When the program chose that id, ComfyUI may have the prompt from before though no
 *   run tells of it (`mayBeThere`).
 * - `Dropped`: ComfyUI has it neither in its queue nor among what it finished. Most
 *   likely someone took it out of the queue, or ComfyUI was restarted. It may also have
 *   finished before that. A run is one of these too when it only looked for a prompt
 *   that was not there, and no other run saw how that one ended.
 * - `Lost`: contact was lost once ComfyUI had it, or may have had it: ComfyUI, or a
 *   host with several, was there when the run began and then didn't answer any more, or
 *   a server in front of it gave up waiting. The run may have finished, and it may
 *   still go on.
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
    open: Schema.optional(RunId),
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
 * Why it went wrong, as far as the runs that worked tell. `like` is the one of
 * them that is most like it.
 *
 * - `Setting`: most likely for these `differences`, or for certain when ComfyUI
 *   refused them. Every run that worked had something else there.
 * - `Unclear`: for one of these `differences`, or for several together.
 * - `NotSettings`: most likely not for its settings, since none of the
 *   `differences` can be the reason. There are none when the other run had the same
 *   settings, up to the node that failed.
 * - `Surroundings`: for something around the run: the `disk` is full, something on
 *   the `network` did not answer, or ComfyUI has no `access` to a file.
 * - `Unknown`: no run that worked says anything about it.
 *
 * @since 0.0.13
 * @category models
 */
export const Why = Schema.TaggedUnion({
  Setting: { like: RunId, differences: Schema.NonEmptyArray(Difference) },
  Unclear: { like: RunId, differences: Schema.NonEmptyArray(Difference) },
  NotSettings: { like: RunId, isSameSeed: Schema.Boolean, differences: Schema.Array(Difference) },
  Surroundings: { what: Schema.Literals(["disk", "network", "access"]) },
  Unknown: {}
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
 * `patch` makes the workflow so. Ask for the same outputs as the run did, if it was
 * only for some of them. `done` is a run that did exactly this, with the same seed, if
 * there is one: its result is the one that was asked for. It is the newest that made
 * all of it, or else the newest that had some of it from before, or found it finished.
 *
 * What another run may be doing already, or may have done unseen, is not among the
 * fixes, since it would be done twice. That is so when nobody knows how its prompt
 * ended, as after someone stopped it, or when its record leaves open whether it gave
 * all of this. The runs from before don't count for `Again` when a run failed by chance:
 * whoever asked for the same after them wanted it anyway. They do count when no record
 * tells who did, and when. So does one that most likely made the same, when nobody can
 * say so for sure.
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
 * first.
 *
 * @since 0.0.13
 * @category models
 */
export const Trouble = Schema.Struct({ run: RunId, what: What, why: Why, fixes: Schema.Array(Fix) })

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
 *   the run before, when that one did without most of what was loaded: it is why it
 *   was not there.
 * - `Anew`: these `nodes` had to run, whose results are usually there from an
 *   earlier run. `because` is what changed. Nothing did when ComfyUI had only
 *   dropped them.
 * - `More`: these `nodes` had more to do, or were not there to run in the others,
 *   `because` of these differences.
 * - `Busy`: each step of these `nodes` took much longer than the settings explain.
 *   Their times are those of one step. Something else used the GPU, most likely.
 * - `Longer`: these `nodes` took longer, `maybe` because of these differences, of
 *   which it is not known what they do to the time. If there are none, nothing shows
 *   why.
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
 * that may still be going on: without it, what it is making can be offered again.
 *
 * `isBlack` says of a run that succeeded whether its pictures came out black,
 * which ComfyUI does not notice and a record can't tell. Such a run counts as
 * failed.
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
 * it, its record has no end yet, or `history` does not have it. Neither when it lost
 * contact and another run saw later how the prompt with this id ended, which is told
 * of that run.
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

const classesOf = (nodes: ReadonlyArray<NodeRef>): ReadonlyArray<string> =>
  Array.map(nodes, ({ classType }) => classType)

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

// What the troubles of one kind have in common. How much memory was asked for is not.
const kindOf = ({ fixes, what, why }: Trouble): string =>
  saying([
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
      NotQueued: ({ _tag, error, mayBeThere, open, status }) => [_tag, error, status, mayBeThere, open !== undefined],
      OutOfMemory: ({ _tag, classType }) => [_tag, classType],
      Refused: ({ _tag, error, problems }) => [
        _tag,
        error,
        Array.map(problems, ({ classType, code, input, value }) => [code, classType, input, value])
      ]
    }),
    Why.match(why, {
      NotSettings: ({ _tag }) => _tag,
      Setting: ({ _tag, differences }) => [_tag, withoutIds(differences)],
      Surroundings: (each) => each,
      Unclear: ({ _tag, differences }) => [_tag, withoutIds(differences)],
      Unknown: ({ _tag }) => _tag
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
 * **Example** (Saying what went wrong)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunHistory, RunWords } from "effect-comfy/records"
 *
 * // Such as "3 ran out of memory. It happened in the upscaler, and everything before it was done."
 * const report = (history: RunHistory.RunHistory) =>
 *   Array.map(RunHistory.troubles(history), (same) => `${same.length} ${RunWords.what(same[0])}. ${RunWords.why(same[0])}`)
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
 * What a run did differently from more than half of the runs like it that worked,
 * the most unusual first. There have to be three of those at least. Several runs of
 * one prompt count once.
 *
 * Its settings are held against the runs that used the same models, once there
 * are three of them: 4 steps are unusual for one model and the only right number
 * for another.
 *
 * **Example** (What sets a run apart)
 *
 * ```ts import.meta.vitest
 * import { DateTime } from "effect"
 * import { RunHistory, RunRecord } from "effect-comfy/records"
 *
 * const run = (second: number, steps: number): RunRecord.RunRecord => ({
 *   version: 1,
 *   id: RunRecord.RunId.make(`20260314-1509${second}000-5f0c1a`),
 *   startedAt: DateTime.makeUnsafe(0),
 *   writtenAt: DateTime.makeUnsafe(0),
 *   key: "3f2a9c01",
 *   workflow: { "3": { class_type: "KSampler", inputs: { seed: second, steps } } },
 *   outcome: { _tag: "Succeeded", files: 1 },
 *   cached: ["3"],
 *   nodes: {},
 *   turns: []
 * })
 * const quick = run(40, 10)
 * const [first] = RunHistory.unusual(RunHistory.make([run(10, 28), run(20, 28), run(30, 30), quick]), quick.id)
 *
 * first?.difference // => { _tag: "Inputs", nodes: [{ node: "3", classType: "KSampler" }], inputs: [{ input: "steps", own: 10, other: 28 }] }
 * first?.count // => 2
 * first?.among // => 3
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
 * **Example** (Finding the same picture with another guidance)
 *
 * ```ts import.meta.vitest
 * import { Array, DateTime } from "effect"
 * import { RunHistory, RunRecord } from "effect-comfy/records"
 *
 * const run = (id: string, seed: number, cfg: number): RunRecord.RunRecord => ({
 *   version: 1,
 *   id: RunRecord.RunId.make(id),
 *   startedAt: DateTime.makeUnsafe(0),
 *   writtenAt: DateTime.makeUnsafe(0),
 *   key: "3f2a9c01",
 *   workflow: { "3": { class_type: "KSampler", inputs: { seed, cfg } } },
 *   outcome: { _tag: "Succeeded", files: 1 },
 *   cached: ["3"],
 *   nodes: {},
 *   turns: []
 * })
 * const first = run("20260314-150926535-5f0c1a", 1, 3)
 * const history = RunHistory.make([
 *   first,
 *   run("20260314-151202118-77aa01", 1, 8),
 *   run("20260314-151644902-0b21c9", 2, 8)
 * ])
 *
 * Array.map(RunHistory.twins(history, first.id), ({ run }) => run) // => ["20260314-151202118-77aa01"]
 * ```
 *
 * @since 0.0.13
 * @category reading
 */
export const twins = (history: RunHistory, id: RunId): ReadonlyArray<Twin> =>
  Option.match(factsOf(history, id), { onNone: () => [], onSome: (own) => twinsOf(history.runs, own) })

/**
 * Why a run took so long, going by the ones like it. None when it did not: it took
 * less than half as long again as usual, or less than two seconds more, or it
 * failed. There have to be three others at least that used the same models and did
 * the main part of its work too: one of its samplers, or of its nodes when it has
 * none. It is the longest that three others ran.
 *
 * What it waited in ComfyUI's queue does not count.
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
 * All that took long, the newest first. Runs that did for the same reason, the
 * largest of theirs, are together.
 *
 * **Example** (Saying what took long)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunHistory, RunWords } from "effect-comfy/records"
 *
 * // Such as "One took 17 seconds instead of 10. Loading the model took 6 seconds."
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

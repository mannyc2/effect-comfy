/**
 * What went on inside ComfyUI while it made a run, and where the time went.
 *
 * ComfyUI tells whoever follows a run which node is at work, and no more: not that the
 * node had to load a model first, nor that ComfyUI had that model a minute before and
 * dropped it. The add-on (`comfyui/effect-comfy-bridge`, from 0.3.0) notes that, and a
 * `RunRecorder` that is given `RunNotes` keeps the notes in the record, as `inside`.
 * Without the add-on a record has none, and nothing else changes.
 *
 * `spent` divides the time of a run into parts, and `RunWords.went` says it in English.
 * `moments` tells it in the order that it happened, for a timeline.
 *
 * @since 0.0.14
 */
import { Effect, type Option, Schema } from "effect"
import { hasOthers } from "./internal/models.ts"
import { changesOf } from "./internal/partChanges.ts"
import { divided, loadedIn } from "./internal/spent.ts"
import { momentsOf } from "./internal/whose.ts"
import { Profile } from "./RunProfile.ts"
import type { RunRecord } from "./RunRecord.ts"

// What a newer add-on says that has no word here yet.
const orOther = <S extends Schema.Codec<string, string>>(known: S, other: S["Type"]) =>
  known.pipe(Schema.catchDecoding(() => Effect.succeedSome(other)))

const Ms = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
const Bytes = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

// -----------------------------------------------------------------------------
// What the add-on notes
// -----------------------------------------------------------------------------

// A model by its class in ComfyUI's code, such as `Flux`, which only ComfyUI's own have.
const named = {
  kind: orOther(Schema.Literals(["model", "clip", "vae", "other"]), "other"),
  model: Schema.optional(Schema.String)
}

/**
 * Why something that ComfyUI had was not there any more, and how long before it had gone.
 *
 * - `room`: ComfyUI dropped it while the prompt `by` ran, or moved it away for the model
 *   `for`. That can be the run's own prompt, and it can be someone else's.
 * - `emptied`: someone had ComfyUI free its memory.
 * - `idle`: a ComfyUI that runs on demand did so itself, as nobody used it.
 * - `other`: it isn't known. Then `ago` says when ComfyUI was last seen to have it.
 *
 * @since 0.0.14
 * @category models
 */
export const Gone = Schema.Struct({
  why: orOther(Schema.Literals(["room", "emptied", "idle", "other"]), "other"),
  ago: Ms,
  by: Schema.optional(Schema.String),
  for: Schema.optional(Schema.Struct(named))
})

/**
 * @since 0.0.14
 * @category models
 */
export type Gone = typeof Gone.Type

/**
 * What ComfyUI's worker was busy with, other than the node's own work.
 *
 * - `reads`: makes a model from its file.
 * - `moves`: puts a model where it computes, which is on the GPU, if there is one.
 * - `casts`: gets the weights of a layer that is about to run. ComfyUI brings a model to
 *   the GPU that way too, while the first step runs.
 * - `downloads`: fetches a file, when that is certain. Code that does so over HTTP by itself `waits`.
 * - `compiles`: compiles a model.
 * - `program`: waits for another program that the node started.
 * - `waits`: waits for an answer from elsewhere, as a node does that calls an API.
 *
 * @since 0.0.14
 * @category models
 */
export const Busy = Schema.Literals(["reads", "moves", "casts", "downloads", "compiles", "program", "waits"])

/**
 * @since 0.0.14
 * @category models
 */
export type Busy = typeof Busy.Type

/**
 * What a node did.
 *
 * - `at`, `ms`: when it began, and how long it took. All times are in milliseconds, and
 *   those that say when count from the beginning of the prompt.
 * - `had`: ComfyUI had this very result before, and dropped it. So the node ran only for that.
 * - `check`: `always` when its own code asks to run every time, and `failed` when that
 *   code was to say whether something changed, and raised an error.
 * - `steps`: which step it reported when. Of many, some are left out.
 * - `spent`: how long it was busy with what. The rest is its own work.
 * - `read`: how many bytes came from the disk in the meantime, and `reading` for how long some
 *   did. Only Linux tells.
 *
 * @since 0.0.14
 * @category models
 */
export const NodeInside = Schema.Struct({
  at: Ms,
  ms: Schema.optional(Ms),
  had: Schema.optional(Gone),
  check: Schema.optional(Schema.Literals(["always", "failed"])).pipe(Schema.catchDecoding(() => Effect.succeedNone)),
  steps: Schema.optional(Schema.Array(Schema.Tuple([Schema.Finite, Ms]))),
  spent: Schema.optional(Schema.Record(Busy, Schema.optionalKey(Ms))),
  read: Schema.optional(Bytes),
  reading: Schema.optional(Ms)
})

/**
 * @since 0.0.14
 * @category models
 */
export type NodeInside = typeof NodeInside.Type

/**
 * That a node asked for a model to be where it computes.
 *
 * - `size`, `was`, `held`: how many bytes it has, how many of them were there before, and
 *   how many after.
 * - `dynamic`: with ComfyUI's DynamicVRAM a model comes in while it is used, as far as there
 *   is room, and `size` is not what it takes there.
 * - `gone`: why it was not there any more, when it had been.
 *
 * @since 0.0.14
 * @category models
 */
export const Load = Schema.Struct({
  node: Schema.String,
  ...named,
  device: Schema.String,
  at: Ms,
  ms: Ms,
  size: Bytes,
  was: Bytes,
  held: Bytes,
  dynamic: Schema.optional(Schema.Boolean),
  gone: Schema.optional(Gone)
})

/**
 * @since 0.0.14
 * @category models
 */
export type Load = typeof Load.Type

/**
 * That a model, or `freed` bytes of it, had to go while a node ran.
 *
 * @since 0.0.14
 * @category models
 */
export const Out = Schema.Struct({ node: Schema.String, ...named, at: Ms, freed: Bytes })

/**
 * @since 0.0.14
 * @category models
 */
export type Out = typeof Out.Type

/**
 * When a node was busy with something other than its own work. Of a long run the
 * shortest are left out, which still count in the node's `spent`.
 *
 * @since 0.0.14
 * @category models
 */
export const Span = Schema.Struct({
  node: Schema.String,
  what: orOther(Schema.Literals([...Busy.literals, "other"]), "other"),
  at: Ms,
  ms: Ms
})

/**
 * @since 0.0.14
 * @category models
 */
export type Span = typeof Span.Type

/**
 * The least memory that was free, in bytes, of how much, and the node that ran then.
 *
 * @since 0.0.14
 * @category models
 */
export const Least = Schema.Struct({ least: Bytes, total: Bytes, node: Schema.optional(Schema.String) })

/**
 * @since 0.0.14
 * @category models
 */
export type Least = typeof Least.Type

/**
 * What the add-on noted of a run.
 *
 * - `addOn`: its version.
 * - `ms`: how long the prompt had been going on by then.
 * - `unfinished`: the run went on after that, and nobody could ask again at its end.
 * - `memory`: the computer's and, of an NVIDIA GPU, the GPU's.
 * - `profile`: a close look at a few steps, or why there is none, when the run asked for one
 *   (`RunProfile`).
 * - `off`: the parts that it could not note, out of `nodes`, `models`, `results`,
 *   `places`, `memory`, `ends` and `profile`.
 *
 * @since 0.0.14
 * @category models
 */
export const Inside = Schema.Struct({
  addOn: Schema.String,
  ms: Ms,
  unfinished: Schema.optional(Schema.Boolean),
  nodes: Schema.Record(Schema.String, NodeInside),
  loads: Schema.Array(Load),
  out: Schema.Array(Out),
  spans: Schema.Array(Span),
  memory: Schema.optional(Schema.Struct({ ram: Schema.optional(Least), gpu: Schema.optional(Least) })),
  // One that can't be read costs a run none of its other notes.
  profile: Schema.optional(Profile).pipe(
    Schema.catchDecoding(() => Effect.succeedSome({ missing: "failed" as const }))
  ),
  off: Schema.Array(Schema.String)
})

/**
 * @since 0.0.14
 * @category models
 */
export type Inside = typeof Inside.Type

// -----------------------------------------------------------------------------
// Where the time went
// -----------------------------------------------------------------------------

/**
 * A node of the run, by its id, with its class when the record has the workflow.
 *
 * @since 0.0.14
 * @category models
 */
export const Where = Schema.Struct({ node: Schema.String, classType: Schema.optional(Schema.String) })

/**
 * @since 0.0.14
 * @category models
 */
export type Where = typeof Where.Type

/**
 * What a part of a run's time went on.
 *
 * - `Loading`: getting a model from its file or from the computer's memory. `nodes` are
 *   those that it held up, and `files` the model's file behind those of the LoRAs on it, or
 *   none when that isn't known. `read` is how much came from the disk, and `reading` for how
 *   long some did. `gone` says why ComfyUI did not have it any more, and `from` where it had
 *   been. `rival` is another model of the same run, when the two had to make room for each
 *   other on the GPU.
 * - `Moving`: weights were moved to the GPU again in every step, as only `held` of a model's
 *   `size` fitted there. With ComfyUI's DynamicVRAM it isn't known how much did.
 * - `Steps`: the steps of a node, each `perStep` long without what was moved in it.
 * - `Busy`: something else that a node waited for.
 * - `Work`: a node's own work. Of one with steps, what is outside of them, when that is much.
 * - `Between`: no node ran.
 *
 * @since 0.0.14
 * @category models
 */
export const Part = Schema.TaggedUnion({
  Loading: {
    ms: Ms,
    nodes: Schema.NonEmptyArray(Where),
    files: Schema.Array(Schema.String),
    ...named,
    size: Schema.optional(Bytes),
    read: Schema.optional(Bytes),
    reading: Schema.optional(Ms),
    gone: Schema.optional(Schema.Struct({ ...Gone.fields, from: Schema.Literals(["memory", "GPU"]) })),
    rival: Schema.optional(Schema.Struct({ ...named, files: Schema.Array(Schema.String) }))
  },
  Moving: { ms: Ms, node: Where, ...named, size: Schema.optional(Bytes), held: Schema.optional(Bytes) },
  Steps: { ms: Ms, node: Where, steps: Schema.Int, perStep: Ms },
  Busy: { ms: Ms, node: Where, what: Schema.Literals(["downloads", "compiles", "program", "waits"]) },
  Work: { ms: Ms, node: Where, isOutsideSteps: Schema.optional(Schema.Boolean) },
  Between: { ms: Ms }
})

/**
 * @since 0.0.14
 * @category models
 */
export type Part = typeof Part.Type

/**
 * The time of a run in its `parts`, which together are all of it. In each list the longest
 * is first.
 *
 * - `waited`: how long the prompt was in ComfyUI's queue before, which `ms` has nothing of.
 * - `again`: the nodes that made what ComfyUI had had before, each with how long it took
 *   and why it was gone.
 * - `always`: the nodes that run every time, each with why (as in `NodeInside.check`) and
 *   how long it took with all that had to run after it.
 *
 * @since 0.0.14
 * @category models
 */
export const Spent = Schema.Struct({
  ms: Ms,
  waited: Schema.optional(Ms),
  parts: Schema.Array(Part),
  again: Schema.Array(Schema.Struct({ ...Where.fields, ms: Ms, gone: Gone })),
  always: Schema.Array(Schema.Struct({ ...Where.fields, ms: Ms, check: Schema.Literals(["always", "failed"]) }))
})

/**
 * @since 0.0.14
 * @category models
 */
export type Spent = typeof Spent.Type

/**
 * Where the time of a run went, as the add-on saw it. None when the record has nothing
 * of that.
 *
 * **Example** (A model that ComfyUI had, and dropped)
 *
 * ```ts import.meta.vitest
 * import { Array, DateTime, Option } from "effect"
 * import { RunInside, RunRecord } from "effect-comfy/records"
 *
 * const run: RunRecord.RunRecord = {
 *   version: 1,
 *   id: RunRecord.RunId.make("20260314-150926535-5f0c1a"),
 *   startedAt: DateTime.makeUnsafe(0),
 *   writtenAt: DateTime.makeUnsafe(0),
 *   key: "3f2a9c01",
 *   workflow: { "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "ink.safetensors" } } },
 *   cached: [],
 *   nodes: {},
 *   turns: [],
 *   inside: {
 *     addOn: "0.3.0",
 *     ms: 51_000,
 *     nodes: { "4": { at: 0, ms: 40_000, spent: { reads: 38_000 }, had: { why: "room", ago: 60_000 } } },
 *     loads: [],
 *     out: [],
 *     spans: [],
 *     off: []
 *   }
 * }
 * const { ms, parts } = Option.getOrThrow(RunInside.spent(run))
 *
 * ms // => 51000
 * Array.map(parts, (part) => [part._tag, part.ms]) // => [["Loading", 38000], ["Between", 11000], ["Work", 2000]]
 * ```
 *
 * @since 0.0.14
 * @category getters
 */
export const spent = (record: Pick<RunRecord, "inside" | "queued" | "running" | "workflow">): Option.Option<Spent> =>
  divided(record)

/**
 * One part of the time of two runs, such as the loading of one model. `before` or `after` is
 * absent when that run had nothing of it. `difference` is how much longer it took in the
 * later run, in milliseconds.
 *
 * @since 0.0.14
 * @category models
 */
export const PartChange = Schema.Struct({
  before: Schema.optional(Part),
  after: Schema.optional(Part),
  difference: Schema.Finite
})

/**
 * @since 0.0.14
 * @category models
 */
export type PartChange = typeof PartChange.Type

/**
 * The parts of two runs' time side by side, those that differ the most first. A model is the
 * same by its file, and anything else by its node.
 *
 * **Example** (The model was still there the second time)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { RunInside } from "effect-comfy/records"
 *
 * const node = { node: "3", classType: "KSampler" }
 * const loading = { _tag: "Loading", ms: 8_000, nodes: [node], files: ["ink.safetensors"], kind: "model" } as const
 * const steps = (ms: number) => ({ _tag: "Steps", ms, node, steps: 20, perStep: ms / 20 }) as const
 *
 * const changes = RunInside.compare(
 *   { ms: 18_000, parts: [steps(10_000), loading], again: [], always: [] },
 *   { ms: 10_200, parts: [steps(10_200)], again: [], always: [] }
 * )
 *
 * Array.map(changes, ({ before, difference }) => [before?._tag, difference]) // => [["Loading", -8000], ["Steps", 200]]
 * ```
 *
 * @since 0.0.14
 * @category getters
 */
export const compare = (before: Spent, after: Spent): ReadonlyArray<PartChange> => changesOf(before, after)

/**
 * What loading models took over several runs.
 *
 * - `runs`: how many of them the add-on noted. The others are left out.
 * - `ms`: how long these took together, and `loading` how much of that went on models.
 * - `again`: how much of it went on models that ComfyUI had in memory, and dropped for one of
 *   the other runs, which used other models.
 *
 * @since 0.0.14
 * @category models
 */
export const Loaded = Schema.Struct({ runs: Schema.Int, ms: Ms, loading: Ms, again: Ms })

/**
 * @since 0.0.14
 * @category models
 */
export type Loaded = typeof Loaded.Type

/**
 * How much of the time of several runs went on loading models, and on loading them again.
 * What was loaded again would not have been if the runs with the same models had come one
 * after another. Of a run that is not among them that isn't known, so it does not count.
 *
 * **Example** (Two workflows in turn)
 *
 * ```ts import.meta.vitest
 * import { RunInside } from "effect-comfy/records"
 *
 * const loader = (file: string) => ({
 *   "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: file } }
 * })
 * const notes = { addOn: "0.3.0", ms: 20_000, loads: [], out: [], spans: [], off: [] }
 * const reads = { at: 0, ms: 8_000, spent: { reads: 8_000 } }
 * const had = { why: "room", ago: 60_000, by: "b" } as const
 *
 * RunInside.loaded([
 *   { promptId: "a", workflow: loader("ink.safetensors"), inside: { ...notes, nodes: { "4": reads } } },
 *   { promptId: "b", workflow: loader("oil.safetensors"), inside: { ...notes, nodes: { "4": reads } } },
 *   { promptId: "c", workflow: loader("ink.safetensors"), inside: { ...notes, nodes: { "4": { ...reads, had } } } }
 * ]) // => { runs: 3, ms: 60000, loading: 24000, again: 8000 }
 * ```
 *
 * @since 0.0.14
 * @category getters
 */
export const loaded = (records: ReadonlyArray<Pick<RunRecord, "inside" | "promptId" | "workflow">>): Loaded =>
  loadedIn(records)

/**
 * Whether a run used a model file that another did not. When ComfyUI dropped a model for such a
 * run, keeping the runs with the same models together saves the loading.
 *
 * **Example** (The same model with another LoRA)
 *
 * ```ts import.meta.vitest
 * import { RunInside } from "effect-comfy/records"
 *
 * const ink = { "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "ink.safetensors" } } }
 * const lora = { "5": { class_type: "LoraLoader", inputs: { model: ["4", 0], lora_name: "wash.safetensors" } } }
 *
 * RunInside.hasOtherModels({ workflow: { ...ink, ...lora } }, { workflow: ink }) // => true
 * RunInside.hasOtherModels({ workflow: ink }, { workflow: { ...ink, ...lora } }) // => false
 * ```
 *
 * @since 0.0.14
 * @category predicates
 */
export const hasOtherModels = (run: Pick<RunRecord, "workflow">, other: Pick<RunRecord, "workflow">): boolean =>
  hasOthers(run, other)

// -----------------------------------------------------------------------------
// In the order that it happened
// -----------------------------------------------------------------------------

/**
 * A stretch of time in which ComfyUI's worker was in one node, busy with one thing: `work`
 * is the node's own, with its steps.
 *
 * @since 0.0.14
 * @category models
 */
export const Moment = Schema.Struct({
  node: Schema.String,
  what: Schema.Literals([...Busy.literals, "work"]),
  at: Ms,
  ms: Ms
})

/**
 * @since 0.0.14
 * @category models
 */
export type Moment = typeof Moment.Type

/**
 * What ComfyUI's worker did, one after another, counted from when ComfyUI began with the
 * prompt. A node that another made, or that ran while another waited, has the time that it
 * ran, so no two overlap. Without the add-on's notes there are none.
 *
 * **Example** (A model is loaded, and then the node goes on)
 *
 * ```ts import.meta.vitest
 * import { RunInside } from "effect-comfy/records"
 *
 * RunInside.moments({
 *   inside: {
 *     addOn: "0.3.0",
 *     ms: 9_000,
 *     nodes: { "4": { at: 0, ms: 9_000 } },
 *     loads: [],
 *     out: [],
 *     spans: [{ node: "4", what: "reads", at: 0, ms: 8_000 }],
 *     off: []
 *   }
 * }) // => [{ node: "4", what: "reads", at: 0, ms: 8000 }, { node: "4", what: "work", at: 8000, ms: 1000 }]
 * ```
 *
 * @since 0.0.14
 * @category getters
 */
export const moments = ({ inside }: Pick<RunRecord, "inside">): ReadonlyArray<Moment> =>
  inside === undefined ? [] : momentsOf(inside)

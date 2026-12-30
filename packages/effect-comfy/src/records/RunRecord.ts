/**
 * The record of one run: what ran and on which ComfyUI, how long it waited,
 * how long each node took, what came from the cache, how it ended and why it
 * failed. `RunRecorder` makes one from a run's events, `RunRecords` keeps them
 * as files, and `RunDiff` and `RunTimeline` read them.
 *
 * A record holds settings and model names. A text that is neither, or that
 * may be neither, is hidden: a prompt, a node's title, a file's name, what an
 * error said. In its place is a mark, `~` and twelve hexadecimal digits, which
 * is the same for the same text in the records of one folder, so that one can
 * still tell that a text changed. `docs/run-records.md` says what is shown.
 *
 * Every time but `startedAt` and `writtenAt` is in milliseconds since the
 * run started, by a clock that setting the computer's time does not move.
 *
 * The format has a version. A field may be added to a version when it is
 * optional; any other change makes a new one, and `decode` reads the versions
 * before it.
 *
 * @since 0.0.7
 */
import { Array, DateTime, Effect, Option, Order, Predicate, Record, Schema, String } from "effect"
import { markPrefix } from "./internal/hiding.ts"
import { filesIn } from "./internal/models.ts"
import { Inside } from "./RunInside.ts"

const ms = Schema.Finite

/**
 * The id of a run, and its file's name: when it started, in UTC, and six
 * hexadecimal digits that tell runs of the same moment apart
 * (`20260314-150926535-5f0c1a`). Sorting ids sorts the runs by when they started.
 *
 * @since 0.0.7
 * @category identifiers
 */
export const RunId = Schema.String.check(Schema.isPattern(/^\d{8}-\d{9}-[0-9a-f]{6}$/)).pipe(Schema.brand("RunId"))

/**
 * @since 0.0.7
 * @category identifiers
 */
export type RunId = typeof RunId.Type

/**
 * Where the workflow came from: a file, one saved in ComfyUI, or its template
 * gallery. The `name` is hidden, except a template's that ComfyUI ships.
 *
 * @since 0.0.7
 * @category models
 */
export const Source = Schema.Struct({
  kind: Schema.Literals(["file", "saved", "gallery"]),
  name: Schema.String
})

/**
 * @since 0.0.7
 * @category models
 */
export type Source = typeof Source.Type

/**
 * The ComfyUI a run went to. `url` is its address without a path, a query or
 * a login. What ComfyUI says of itself is there when it answered in time;
 * through a host with several backends it is known only for a run pinned to
 * one. `bootId` is another each time ComfyUI starts, which empties its cache,
 * from a version that reports it (0.48). A run that queued its prompt has that of
 * the start in which it did. `answered` is true when ComfyUI or such
 * a host was there, but gave no `bootId`, and false when it was asked and gave no
 * answer (since 0.0.13).
 *
 * @since 0.0.7
 * @category models
 */
export const Server = Schema.Struct({
  url: Schema.optional(Schema.String),
  backend: Schema.optional(Schema.String),
  answered: Schema.optional(Schema.Boolean),
  comfyui: Schema.optional(Schema.String),
  pytorch: Schema.optional(Schema.String),
  python: Schema.optional(Schema.String),
  os: Schema.optional(Schema.String),
  devices: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, vramTotal: Schema.Finite }))),
  bootId: Schema.optional(Schema.String)
})

/**
 * @since 0.0.7
 * @category models
 */
export type Server = typeof Server.Type

/**
 * What a node did, over all its turns: a node in a loop has several.
 *
 * - `ms`: how long it ran, without the turn it is in.
 * - `turns`: how many times it started.
 * - `steps`: the steps it reported, over all its progress bars.
 * - `firstStepMs`: from its first start to its first step. A sampler loads its
 *   model in that time.
 * - `timedSteps`, `timedMs`: the steps after the second that each turn reported, and
 *   how long they took: what `stepsPerSecond` divides. Of a turn that reported two, and
 *   in records from before 0.0.16, they are those after the first. ComfyUI reports a
 *   step before the GPU is done with it, so the second comes too soon after one that
 *   waited for its model.
 * - `since`: when the turn it is in began, while it runs.
 * - `bar`: the progress it showed last, while it runs.
 *
 * @since 0.0.7
 * @category models
 */
export const NodeRun = Schema.Struct({
  ms,
  turns: Schema.Int,
  steps: Schema.optional(Schema.Finite),
  firstStepMs: Schema.optional(ms),
  timedSteps: Schema.optional(Schema.Finite),
  timedMs: Schema.optional(ms),
  since: Schema.optional(ms),
  bar: Schema.optional(Schema.Struct({ value: Schema.Finite, max: Schema.Finite }))
})

/**
 * @since 0.0.7
 * @category models
 */
export type NodeRun = typeof NodeRun.Type

/**
 * One turn of a node, from its start to its end.
 *
 * @since 0.0.7
 * @category models
 */
export const Turn = Schema.Struct({ node: Schema.String, start: ms, end: ms })

/**
 * @since 0.0.7
 * @category models
 */
export type Turn = typeof Turn.Type

/**
 * Why a workflow, or a part of it, did not run: the `code` of ComfyUI's report
 * (`value_not_in_list`) or of this library's own check (`UnknownChoice`), and
 * the node and input it is about.
 *
 * @since 0.0.7
 * @category models
 */
export const Problem = Schema.Struct({
  code: Schema.String,
  node: Schema.optional(Schema.String),
  classType: Schema.optional(Schema.String),
  input: Schema.optional(Schema.String)
})

/**
 * @since 0.0.7
 * @category models
 */
export type Problem = typeof Problem.Type

/**
 * How a run ended.
 *
 * - `Succeeded`: with how many files it saved in ComfyUI's output folder.
 * - `Failed`: a node raised an error. `message` is the part of it that is a
 *   known wording of PyTorch's or ComfyUI's (`mat1 and mat2 shapes cannot be
 *   multiplied (77x768 and 1024x320)`), and hidden when there is none.
 * - `Interrupted`: someone interrupted the prompt.
 * - `Stopped`: whoever followed the run stopped, as Ctrl-C does. That takes the
 *   prompt off ComfyUI too, but not one that the run had only `found` there, nor
 *   when ComfyUI can't be told, nor over plain HTTP to a `ComfyHost`. The record
 *   doesn't say whether it did, so the prompt may have gone on.
 * - `Refused`: it was never queued, for its `problems`.
 * - `Broken`: contact with ComfyUI was lost, or something else than the
 *   workflow went wrong. How the prompt ended is not known when it had been
 *   queued. `status` is the HTTP status ComfyUI answered with, if it did.
 *
 * @since 0.0.7
 * @category models
 */
export const Outcome = Schema.TaggedUnion({
  Succeeded: { files: Schema.Int },
  Failed: {
    node: Schema.optional(Schema.String),
    classType: Schema.optional(Schema.String),
    exceptionType: Schema.optional(Schema.String),
    outOfMemory: Schema.Boolean,
    message: Schema.String
  },
  Interrupted: { node: Schema.optional(Schema.String) },
  Stopped: {},
  Refused: { error: Schema.String, problems: Schema.Array(Problem) },
  Broken: { error: Schema.String, status: Schema.optional(Schema.Int) }
})

/**
 * @since 0.0.7
 * @category models
 */
export type Outcome = typeof Outcome.Type

/**
 * A node of the recorded workflow. It has the shape of ComfyUI's API format,
 * for `ApiWorkflow`'s functions to read. It is not for running again: ComfyUI
 * would take the mark of a hidden text for the prompt.
 *
 * @since 0.0.7
 * @category models
 */
export const RecordedNode = Schema.Struct({
  class_type: Schema.String,
  inputs: Schema.Record(Schema.String, Schema.Json)
})

/**
 * @since 0.0.7
 * @category models
 */
export type RecordedNode = typeof RecordedNode.Type

/**
 * The record of a run.
 *
 * - `startedAt`: when the run started, before anything was sent.
 * - `writtenAt`: when the record was last written, which is every few seconds
 *   while the run lasts.
 * - `key`: names the key the hidden texts are marked with. Marks of different
 *   keys say nothing about each other.
 * - `promptId`: what ComfyUI calls it. Several runs have the same one when a
 *   program followed its prompt again, or sent it again under that id.
 * - `workflow`: what the run was to queue. Absent until it is known, and when
 *   nobody told the run, such as one that only watched its prompt.
 * - `outputs`: the output nodes that the run asked for, when it was only some of
 *   them. Absent when it was all of them, and when nobody told the run, such as one
 *   from before 0.0.13.
 * - `found`: true when ComfyUI had the prompt already, under an id that the program
 *   chose or watched. It may have been queued with another `workflow`, or for other
 *   `outputs`, than this run was told. A run that found it finished has no `queued`
 *   instead, and one from before 0.0.13 says nothing of it.
 * - `queued`, `running`: when ComfyUI took the prompt, and when an event first
 *   showed it running, which is absent when only ComfyUI's queue did.
 * - `began`: when a run that `found` its prompt heard ComfyUI start it. Without
 *   that it may have come later, and `nodes` and `cached` can lack what was before.
 * - `lastEvent`: when ComfyUI was last heard from about it.
 * - `ended` and `outcome`: absent while it runs.
 * - `cached`: the nodes whose results came from the cache.
 * - `nodes`: what each node that ran did, by its id.
 * - `turns`: when each of them ran, in the order they ended. A long loop has
 *   more than are kept: `turnsLeftOut` counts the rest, whose times are still
 *   in `nodes`.
 * - `leftOut`: why ComfyUI queued the workflow without some of its outputs.
 * - `inside`: what ComfyUI's add-on noted of the run (`RunInside`), when it has the
 *   add-on. Its times count from when ComfyUI began with the prompt.
 *
 * @since 0.0.7
 * @category models
 */
export const RunRecord = Schema.Struct({
  version: Schema.Literal(1),
  id: RunId,
  startedAt: Schema.DateTimeUtcFromString,
  writtenAt: Schema.DateTimeUtcFromString,
  key: Schema.String,
  source: Schema.optional(Source),
  server: Schema.optional(Server),
  promptId: Schema.optional(Schema.String),
  queueNumber: Schema.optional(Schema.Finite),
  workflow: Schema.optional(Schema.Record(Schema.String, RecordedNode)),
  outputs: Schema.optional(Schema.Array(Schema.String)),
  found: Schema.optional(Schema.Boolean),
  queued: Schema.optional(ms),
  running: Schema.optional(ms),
  began: Schema.optional(ms),
  lastEvent: Schema.optional(ms),
  ended: Schema.optional(ms),
  outcome: Schema.optional(Outcome),
  cached: Schema.Array(Schema.String),
  nodes: Schema.Record(Schema.String, NodeRun),
  turns: Schema.Array(Turn),
  turnsLeftOut: Schema.optional(Schema.Int),
  leftOut: Schema.optional(Schema.Array(Problem)),
  inside: Schema.optional(Inside)
})

/**
 * @since 0.0.7
 * @category models
 */
export type RunRecord = typeof RunRecord.Type

/**
 * How a run stands. Besides the ways it can end (`Outcome`), it is `running`
 * while its record is being written, and `lost` once that stopped before the
 * run ended: the program that followed it was killed, most likely. What became
 * of the prompt on ComfyUI is not known then.
 *
 * @since 0.0.7
 * @category models
 */
export type Status = "running" | "succeeded" | "failed" | "interrupted" | "stopped" | "refused" | "broken" | "lost"

/**
 * How often the record of a run is written again while nothing happens, in
 * milliseconds, to tell that the run is still followed.
 *
 * @since 0.0.7
 * @category constants
 */
export const heartbeatMs = 5_000

/**
 * How long after its record was last written a run counts as lost, in
 * milliseconds.
 *
 * @since 0.0.7
 * @category constants
 */
export const silentAfterMs = 4 * heartbeatMs

/**
 * How a run stands at `now`.
 *
 * @since 0.0.7
 * @category getters
 */
export const statusOf = (record: RunRecord, now: DateTime.DateTime): Status =>
  record.outcome === undefined
    ? DateTime.toEpochMillis(now) - DateTime.toEpochMillis(record.writtenAt) > silentAfterMs
      ? "lost"
      : "running"
    : Outcome.match(record.outcome, {
        Succeeded: (): Status => "succeeded",
        Failed: (): Status => "failed",
        Interrupted: (): Status => "interrupted",
        Stopped: (): Status => "stopped",
        Refused: (): Status => "refused",
        Broken: (): Status => "broken"
      })

/**
 * Where the time of a run went, in milliseconds.
 *
 * - `total`: from its start to its end, or as far as it is known to have got.
 * - `preparing`: until ComfyUI had queued it: the client read the workflow,
 *   checked it, and sent its files.
 * - `waiting`: in ComfyUI's queue, once it was in it.
 * - `running`: from then on, once it ran.
 * - `outsideNodes`: the part of `running` in which no node ran. Absent when
 *   the record left out some turns of a long loop.
 *
 * @since 0.0.7
 * @category models
 */
export const Times = Schema.Struct({
  total: ms,
  preparing: ms,
  waiting: Schema.optional(ms),
  running: Schema.optional(ms),
  outsideNodes: Schema.optional(ms)
})

/**
 * @since 0.0.7
 * @category models
 */
export type Times = typeof Times.Type

/**
 * How long after its start a run is known to have lasted: until its end, until
 * `now` while it runs, and until its record was last written when it is lost.
 *
 * @since 0.0.7
 * @category getters
 */
export const lastedMs = (record: RunRecord, now: DateTime.DateTime): number => {
  const seen = statusOf(record, now) === "running" ? now : record.writtenAt
  // The clock on the wall may have been set back since.
  return (
    record.ended ??
    Math.max(record.lastEvent ?? 0, DateTime.toEpochMillis(seen) - DateTime.toEpochMillis(record.startedAt))
  )
}

// How much of the time any of these turns covers: nodes can run at once.
const covered = (turns: ReadonlyArray<Pick<Turn, "end" | "start">>): number =>
  Array.reduce(
    Array.sortWith(turns, ({ start }) => start, Order.Number),
    { ms: 0, until: 0 },
    ({ ms: before, until }, { end, start }) => ({
      ms: before + Math.max(0, end - Math.max(start, until)),
      until: Math.max(until, end)
    })
  ).ms

/**
 * Where the time of a run went, as far as it is known at `now`.
 *
 * @since 0.0.7
 * @category getters
 */
export const timesOf = (record: RunRecord, now: DateTime.DateTime): Times => {
  const total = lastedMs(record, now)
  const { queued, running, turns, turnsLeftOut } = record
  const active = Array.getSomes(
    Array.map(Record.values(record.nodes), ({ since }) =>
      Option.map(Option.fromUndefinedOr(since), (start) => ({ start, end: total }))
    )
  )
  return {
    total,
    preparing: queued ?? running ?? total,
    waiting: queued === undefined ? undefined : (running ?? total) - queued,
    running: running === undefined ? undefined : total - running,
    outsideNodes:
      running === undefined || turnsLeftOut !== undefined
        ? undefined
        : Math.max(0, total - running - covered([...turns, ...active]))
  }
}

/**
 * The model files a run used, in the order its workflow names them.
 *
 * @since 0.0.7
 * @category getters
 */
export const modelsOf = ({ workflow = {} }: Pick<RunRecord, "workflow">): ReadonlyArray<string> =>
  Array.dedupe(Array.flatMap(Record.values(workflow), (node) => filesIn(node)))

/**
 * The steps a node did in a second, from its second step on, or `undefined`
 * when it reported fewer than two, or all of them at once. Of just two it is too
 * high when the first waited for the model.
 *
 * **Example** (Reading how fast a sampler was)
 *
 * ```ts import.meta.vitest
 * import { RunRecord } from "effect-comfy/records"
 *
 * RunRecord.stepsPerSecond({ ms: 9000, turns: 1, steps: 20, firstStepMs: 4200, timedSteps: 18, timedMs: 4500 }) // => 4
 * ```
 *
 * @since 0.0.7
 * @category getters
 */
export const stepsPerSecond = ({ timedMs = 0, timedSteps = 0 }: NodeRun): number | undefined =>
  timedSteps > 0 && timedMs > 0 ? (timedSteps * 1000) / timedMs : undefined

/**
 * Whether a value in a record is the mark of a hidden text.
 *
 * **Example** (Telling a hidden text from one that is shown)
 *
 * ```ts import.meta.vitest
 * import { RunRecord } from "effect-comfy/records"
 *
 * RunRecord.isHidden("~3f2a9c01b2c3") // => true
 * RunRecord.isHidden("euler") // => false
 * RunRecord.isHidden(20) // => false
 * ```
 *
 * @since 0.0.7
 * @category predicates
 */
export const isHidden = (value: unknown): boolean => Predicate.isString(value) && String.startsWith(value, markPrefix)

/**
 * Why a text is not a record this version can read: a newer version wrote it,
 * or it is `damaged`.
 *
 * @since 0.0.7
 * @category errors
 */
export class UnreadableRecord extends Schema.TaggedError<UnreadableRecord, { readonly brand: unique symbol }>()(
  "UnreadableRecord",
  { reason: Schema.Literals(["newer", "damaged", "unavailable"]) }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return {
      newer: "A newer version of effect-comfy wrote this run record. Update to read it.",
      damaged: "This is not a run record, or it is damaged.",
      unavailable: "The file of this run record cannot be opened. It may belong to another user."
    }[this.reason]
  }
}

const Json = Schema.fromJsonString(RunRecord)
const Version = Schema.fromJsonString(Schema.Struct({ version: Schema.Int }))

/**
 * A record as the text of its file.
 *
 * @since 0.0.7
 * @category codecs
 */
export const encode = (record: RunRecord): Effect.Effect<string, Schema.SchemaError> =>
  Schema.encodeEffect(Json)(record)

/**
 * Reads a record from the text of its file, of this version of the format or
 * one before it.
 *
 * @since 0.0.7
 * @category codecs
 */
export const decode = Effect.fnUntraced(function* (text: string): Effect.fn.Return<RunRecord, UnreadableRecord> {
  const damaged = new UnreadableRecord({ reason: "damaged" })
  const { version } = yield* Effect.mapError(Schema.decodeEffect(Version)(text), () => damaged)
  if (version > 1) {
    return yield* new UnreadableRecord({ reason: "newer" })
  }
  return yield* Effect.mapError(Schema.decodeEffect(Json)(text), () => damaged)
})

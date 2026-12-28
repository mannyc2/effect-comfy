/**
 * `comfy trace`: reads the records that `comfy run` leaves (`RunRecords`). It
 * asks ComfyUI nothing, so it works when that is off or busy. Each subcommand
 * prints text for people, or one JSON document with `--json`.
 */
import {
  Array,
  type Config,
  Console,
  DateTime,
  Effect,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  Record,
  Result,
  Schema
} from "effect"
import { Argument, CliError, Command, Flag } from "effect/cli"
import { RunDiff, RunInside, RunRecord, RunRecords, RunTimeline, type RunWords } from "effect-comfy/records"
import { comfyRecord } from "../internal/config.ts"
import type { Subcommand } from "../internal/subcommand.ts"
import * as Text from "../internal/traceText.ts"

const Json = { space: 2 }

// A run in a list, without its workflow and its turns.
const Summary = Schema.Struct({
  id: RunRecord.RunId,
  status: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  source: Schema.optional(RunRecord.Source),
  server: Schema.optional(RunRecord.Server),
  promptId: Schema.optional(Schema.String),
  models: Schema.Array(Schema.String),
  times: RunRecord.Times,
  ran: Schema.Int,
  cached: Schema.Int,
  outcome: Schema.optional(RunRecord.Outcome)
})
const Unreadable = Schema.Struct({ id: RunRecord.RunId, unreadable: RunRecord.UnreadableRecord.fields.reason })
const ListJson = Schema.fromJsonString(Schema.Array(Schema.Union([Summary, Unreadable])), Json)

const Shown = Schema.Struct({
  status: Schema.String,
  times: RunRecord.Times,
  spent: Schema.optional(RunInside.Spent),
  record: RunRecord.RunRecord
})
const ShownJson = Schema.fromJsonString(Shown, Json)
const InProgressJson = Schema.fromJsonString(Schema.Array(Shown), Json)
const DiffJson = Schema.fromJsonString(RunDiff.RunDiff, Json)
const TraceJson = Schema.fromJsonString(RunTimeline.Trace)

const summaryOf = (record: RunRecord.RunRecord, now: DateTime.DateTime): typeof Summary.Type => ({
  id: record.id,
  status: RunRecord.statusOf(record, now),
  startedAt: record.startedAt,
  source: record.source,
  server: record.server,
  promptId: record.promptId,
  models: RunRecord.modelsOf(record),
  times: RunRecord.timesOf(record, now),
  ran: Record.size(record.nodes),
  cached: record.cached.length,
  outcome: record.outcome
})

const shownOf = (record: RunRecord.RunRecord, now: DateTime.DateTime): typeof Shown.Type => ({
  status: RunRecord.statusOf(record, now),
  times: RunRecord.timesOf(record, now),
  spent: Option.getOrUndefined(RunInside.spent(record)),
  record
})

/** The records cannot be read, or not the one that was asked for. */
export class TraceUnavailable extends Schema.TaggedError<TraceUnavailable, { readonly brand: unique symbol }>()(
  "TraceUnavailable",
  { reason: Schema.String }
) {
  override get message(): string {
    return this.reason
  }

  override get [CliError.userMessage](): string {
    return `comfy trace: ${this.reason}`
  }
}

const orUnavailable = <A, R>(self: Effect.Effect<A, RunRecords.FindError, R>): Effect.Effect<A, TraceUnavailable, R> =>
  Effect.mapError(self, ({ message }) => new TraceUnavailable({ reason: message }))

const find = (run: string) => Effect.flatMap(RunRecords.RunRecords, (records) => orUnavailable(records.find(run)))

// What to call the runs that this one's notes name by their prompts, as far as they are recorded here.
const othersOf = Effect.fnUntraced(function* (record: RunRecord.RunRecord) {
  const { inside, promptId } = record
  const records = yield* RunRecords.RunRecords
  const gone = [
    ...Array.map(Record.values(inside?.nodes ?? {}), ({ had }) => had),
    ...Array.map(inside?.loads ?? [], (load) => load.gone)
  ]
  const prompts = Array.dedupe(Array.flatMap(gone, (each) => (each?.by === undefined ? [] : [each.by])))
  const runs = new Map(
    yield* Effect.forEach(prompts, (prompt) =>
      Effect.map(Effect.option(records.find(prompt)), (found) => [prompt, Option.getOrUndefined(found)] as const)
    )
  )
  const others: RunWords.Others = {
    prompt: promptId,
    nameOf: (prompt) => {
      const other = runs.get(prompt)
      return other === undefined ? undefined : `run ${Text.shortId(other.id)}`
    },
    hasOtherModels: (prompt) => {
      const other = runs.get(prompt)
      return other !== undefined && RunInside.hasOtherModels(other, record)
    }
  }
  return others
})

const json = Flag.Boolean("json").pipe(Flag.withDescription("Print JSON, for programs"), Flag.withDefault(false))

const runArgument = (name: string, what: string) =>
  Argument.String(name).pipe(
    Argument.withDescription(
      `${what}: its id in comfy trace list, the start of its prompt id, last, or last-1 for the one before`
    )
  )

const list = Command.make(
  "list",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withSchema(Schema.Int.check(Schema.isGreaterThan(0))),
      Flag.withDescription("How many runs to list, the newest first"),
      Flag.withDefault(20)
    ),
    json
  },
  Effect.fnUntraced(function* (input) {
    const records = yield* RunRecords.RunRecords
    const runs = yield* orUnavailable(records.recent(input.limit))
    const now = yield* DateTime.now
    if (input.json) {
      const summaries = Array.map(runs, ({ id, record }) =>
        Result.match(record, {
          onFailure: ({ reason }) => ({ id, unreadable: reason }),
          onSuccess: (found) => summaryOf(found, now)
        })
      )
      yield* Console.log(yield* Schema.encodeEffect(ListJson)(summaries))
    } else if (Array.isReadonlyArrayNonEmpty(runs)) {
      yield* Console.log(Text.print(Text.list(runs, now)))
    } else {
      yield* Console.log(`No runs are recorded in ${Option.getOrElse(records.directory, () => "")}`)
    }
    if (!(yield* comfyRecord)) {
      yield* Console.error("COMFY_RECORD turns records off: comfy run leaves one only with --record.")
    }
  })
).pipe(Command.withDescription("List the recorded runs, the newest first."))

const show = Command.make(
  "show",
  { run: runArgument("run", "The run").pipe(Argument.withDefault("last")), json },
  Effect.fnUntraced(function* (input) {
    const record = yield* find(input.run)
    const now = yield* DateTime.now
    yield* Console.log(
      input.json
        ? yield* Schema.encodeEffect(ShownJson)(shownOf(record, now))
        : Text.print(Text.show(record, now, yield* othersOf(record)))
    )
  })
).pipe(
  Command.withDescription(
    "Sum up one run, the last by default: what ran where, how long it waited, how long each node took, what came from the cache, and why it failed."
  )
)

const diff = Command.make(
  "diff",
  {
    before: runArgument("before", "The earlier run").pipe(Argument.withDefault("last-1")),
    after: runArgument("after", "The later run").pipe(Argument.withDefault("last")),
    json
  },
  Effect.fnUntraced(function* (input) {
    const before = yield* find(input.before)
    const after = yield* find(input.after)
    const now = yield* DateTime.now
    const compared = RunDiff.compare(before, after, now)
    yield* Console.log(
      input.json
        ? yield* Schema.encodeEffect(DiffJson)(compared)
        : Text.print(Text.diff(before, after, compared, now, yield* othersOf(after)))
    )
  })
).pipe(
  Command.withDescription(
    "Compare two runs, the last two by default: what changed in the workflow, where the time went, and which nodes ran again."
  )
)

const now = Command.make(
  "now",
  { json },
  Effect.fnUntraced(function* (input) {
    const records = yield* RunRecords.RunRecords
    const runs = yield* orUnavailable(records.inProgress)
    const at = yield* DateTime.now
    yield* Console.log(
      input.json
        ? yield* Schema.encodeEffect(InProgressJson)(Array.map(runs, (record) => shownOf(record, at)))
        : Text.print(Text.inProgress(runs, at))
    )
  })
).pipe(Command.withDescription("Show what each comfy run in progress on this computer does now."))

const exportRun = Command.make(
  "export",
  {
    run: runArgument("run", "The run").pipe(Argument.withDefault("last")),
    out: Flag.File("out").pipe(
      Flag.withDescription("Write the timeline to this file instead of printing it"),
      Flag.optional
    )
  },
  Effect.fnUntraced(function* (input) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const record = yield* find(input.run)
    const trace = yield* Schema.encodeEffect(TraceJson)(RunTimeline.trace(record, yield* DateTime.now))
    if (Option.isNone(input.out)) {
      return yield* Console.log(trace)
    }
    yield* fs.makeDirectory(path.dirname(input.out.value), { recursive: true })
    yield* fs.writeFileString(input.out.value, trace)
    return yield* Console.error(`wrote run ${record.id} to ${input.out.value}: open it at https://ui.perfetto.dev`)
  })
).pipe(
  Command.withDescription(
    "Export a run, the last by default, as a timeline that Perfetto (https://ui.perfetto.dev) opens, in Chrome's trace format."
  )
)

/** The command, which reads the records in `RunRecords`. */
export const trace: Subcommand<
  "trace",
  CliError.CliError | TraceUnavailable | Schema.SchemaError | PlatformError.PlatformError | Config.ConfigError,
  RunRecords.RunRecords | FileSystem.FileSystem | Path.Path
> = Command.make("trace").pipe(
  Command.withDescription("Look into the runs that comfy run recorded on this computer."),
  Command.withSubcommands([list, show, diff, now, exportRun])
)

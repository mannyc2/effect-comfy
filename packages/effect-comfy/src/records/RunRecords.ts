/**
 * Where run records are kept: a folder with a JSON file for each run, named by
 * its `RunId`, and `run-records.key`, which their hidden texts are marked with.
 *
 * Nothing is written until something records a run (`RunRecorder`), so
 * providing `layer` alone does nothing. A file is written whole under another
 * name and then renamed, so several programs can use a folder at once, and one
 * that is killed as it writes damages nothing. The oldest records are removed
 * once there are too many (`Keep`). Any other file in the folder is left alone.
 *
 * `layer` uses the folder that the `comfy` command uses, so a program that
 * provides it reads the records of `comfy run`.
 *
 * @since 0.0.7
 */
import {
  Array,
  Config,
  Context,
  Effect,
  type FileSystem,
  Layer,
  Number,
  Option,
  Path,
  type PlatformError,
  Result,
  Schema,
  String
} from "effect"
import { Mac, SecureRandom } from "effect/crypto"
import { makeFiles } from "./internal/files.ts"
import { makeMarker } from "./internal/key.ts"
import * as RunRecord from "./RunRecord.ts"

/**
 * How many records a folder keeps: the newest `runs`, or fewer when their
 * files take more than `bytes` together. The newest is always kept.
 *
 * @since 0.0.7
 * @category models
 */
export interface Keep {
  readonly runs: number
  readonly bytes: number
}

/**
 * What a folder keeps unless told otherwise: 500 runs, in no more than 50 MB.
 * A run of an ordinary workflow takes a few kilobytes.
 *
 * @since 0.0.7
 * @category constants
 */
export const defaultKeep: Keep = { runs: 500, bytes: 50_000_000 }

/**
 * The folder of the records cannot be read or written, for `reason`.
 *
 * @since 0.0.7
 * @category errors
 */
export class RecordsUnavailable extends Schema.TaggedError<RecordsUnavailable, { readonly brand: unique symbol }>()(
  "RecordsUnavailable",
  { directory: Schema.optional(Schema.String), reason: Schema.String }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return this.directory === undefined
      ? `There is no folder for run records: ${this.reason}`
      : `The run records in ${this.directory} are not available: ${this.reason}`
  }
}

/**
 * No record matches `run`: the end of an id, a prompt id, `last` or `last-2`.
 *
 * @since 0.0.7
 * @category errors
 */
export class RunNotFound extends Schema.TaggedError<RunNotFound, { readonly brand: unique symbol }>()("RunNotFound", {
  run: Schema.String,
  directory: Schema.String
}) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return `No run record in ${this.directory} matches "${this.run}"`
  }
}

/**
 * More than one record matches `run`: more of the id tells them apart.
 *
 * @since 0.0.7
 * @category errors
 */
export class AmbiguousRun extends Schema.TaggedError<AmbiguousRun, { readonly brand: unique symbol }>()(
  "AmbiguousRun",
  { run: Schema.String, matches: Schema.Array(RunRecord.RunId) }
) {
  /**
   * @since 0.0.7
   */
  override get message(): string {
    return `"${this.run}" matches ${this.matches.length} runs: ${Array.join(Array.take(this.matches, 5), ", ")}`
  }
}

/**
 * How finding one record can fail.
 *
 * @since 0.0.7
 * @category errors
 */
export type FindError = RunNotFound | AmbiguousRun | RunRecord.UnreadableRecord | RecordsUnavailable

/**
 * A run as `recent` lists it: its record, or why its file cannot be read.
 *
 * @since 0.0.7
 * @category models
 */
export interface Listed {
  readonly id: RunRecord.RunId
  readonly record: Result.Result<RunRecord.RunRecord, RunRecord.UnreadableRecord>
}

/**
 * Marks the texts that a record hides. `id` names the key: marks of different
 * keys cannot be compared.
 *
 * @since 0.0.7
 * @category models
 */
export interface Marker {
  readonly id: string
  readonly mark: (text: string) => Effect.Effect<string>
}

/**
 * The records of one folder.
 *
 * - `directory`: the folder, when one is known.
 * - `marker`: marks texts with the folder's key, which is made when there is
 *   none. When it cannot be kept, a key that is used once takes its place, and
 *   the marks can be compared with no other record's.
 * - `save`: writes a record, over the one with the same id.
 * - `prune`: removes the oldest records beyond what the folder keeps.
 * - `recent`: the newest records, newest first.
 * - `inProgress`: the records of runs that are being followed now.
 * - `find`: the record that `run` names: `last`, `last-1` for the one before,
 *   a part of the id that no other has, or the start of a prompt id.
 *
 * @since 0.0.7
 * @category services
 */
export class RunRecords extends Context.Service<
  RunRecords,
  {
    readonly directory: Option.Option<string>
    readonly marker: Effect.Effect<Marker>
    readonly save: (record: RunRecord.RunRecord) => Effect.Effect<void, RecordsUnavailable>
    readonly prune: Effect.Effect<void, RecordsUnavailable>
    readonly recent: (limit: number) => Effect.Effect<ReadonlyArray<Listed>, RecordsUnavailable>
    readonly inProgress: Effect.Effect<ReadonlyArray<RunRecord.RunRecord>, RecordsUnavailable>
    readonly find: (run: string) => Effect.Effect<RunRecord.RunRecord, FindError>
  }
>()("effect-comfy/records/RunRecords") {}

// A folder of the environment that is not absolute counts as none, as the XDG
// specification asks.
const folder = (path: Path.Path, name: string): Config.Config<Option.Option<string>> =>
  Config.map(Config.option(Config.String(name)), (found) => Option.filter(found, (at) => path.isAbsolute(at)))

const defaultDirectory = (path: Path.Path): Config.Config<Option.Option<string>> =>
  Config.map(
    Config.all({
      chosen: Config.option(Config.String("COMFY_RECORD_DIR")),
      state: folder(path, "XDG_STATE_HOME"),
      appData: folder(path, "LOCALAPPDATA"),
      home: folder(path, "HOME")
    }),
    ({ appData, chosen, home, state }) =>
      Option.orElse(
        Option.map(
          Option.filter(chosen, (at) => String.isNonEmpty(at)),
          (at) => path.resolve(at)
        ),
        () =>
          Option.map(
            Option.firstSomeOf([state, appData, Option.map(home, (at) => path.join(at, ".local", "state"))]),
            (at) => path.join(at, "effect-comfy", "runs")
          )
      )
  )

const make = Effect.fnUntraced(function* (options: { readonly directory: Option.Option<string>; readonly keep: Keep }) {
  const { directory, keep } = options
  const files = yield* makeFiles
  const { marker } = yield* makeMarker(directory, files.makeFolder)

  const onDisk = <A>(effect: Effect.Effect<A, PlatformError.PlatformError>): Effect.Effect<A, RecordsUnavailable> =>
    Effect.mapError(
      effect,
      (error) => new RecordsUnavailable({ directory: Option.getOrUndefined(directory), reason: error.message })
    )

  // Runs `use` in the folder, when there is one.
  const inFolder = <A, E>(use: (at: string) => Effect.Effect<A, E>): Effect.Effect<A, E | RecordsUnavailable> =>
    Option.match(directory, {
      onNone: () =>
        Effect.fail(new RecordsUnavailable({ reason: "no home folder is known. Set COMFY_RECORD_DIR to one." })),
      onSome: (at) => use(at)
    })

  const find = Effect.fnUntraced(function* (at: string, run: string): Effect.fn.Return<RunRecord.RunRecord, FindError> {
    const missing = new RunNotFound({ run, directory: at })
    const readOne = (id: Option.Option<RunRecord.RunId>) =>
      Effect.fromOption(id, () => missing).pipe(
        Effect.flatMap((known) => files.read(at, known)),
        Effect.flatMap((listed) => Effect.fromOption(listed, () => missing)),
        Effect.flatMap(({ record }) => Effect.fromResult(record))
      )
    const all = yield* onDisk(files.ids(at))
    const back = Option.flatMap(String.match(run, /^last(?:-(\d+))?$/), ([, count = "0"]) => Number.parse(count))
    if (Option.isSome(back)) {
      return yield* readOne(Array.get(all, back.value))
    }
    if (String.isEmpty(run)) {
      return yield* missing
    }
    const matches = Array.filter(all, (id) => String.includes(id, run))
    if (matches.length > 1) {
      return yield* new AmbiguousRun({ run, matches })
    }
    if (Array.isReadonlyArrayNonEmpty(matches)) {
      return yield* readOne(Array.head(matches))
    }
    const listed = yield* files.readAll(at, all)
    return yield* Effect.fromOption(
      Array.findFirst(
        Array.getSomes(Array.map(listed, ({ record }) => Result.getSuccess(record))),
        ({ promptId }) => promptId !== undefined && String.startsWith(promptId, run)
      ),
      () => missing
    )
  })

  return RunRecords.of({
    directory,
    marker,
    save: (record) =>
      inFolder((at) =>
        Effect.flatMap(Effect.orDie(RunRecord.encode(record)), (text) => onDisk(files.write(at, record.id, text)))
      ),
    prune: inFolder((at) => onDisk(files.prune(at, keep))),
    recent: (limit) =>
      inFolder((at) => Effect.flatMap(onDisk(files.ids(at)), (all) => files.readAll(at, Array.take(all, limit)))),
    inProgress: inFolder((at) => onDisk(files.inProgress(at))),
    find: (run) => inFolder((at) => find(at, run))
  })
})

const layerMac = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

/**
 * Keeps records in `directory`, or, without one, in the folder `layer` uses.
 *
 * @since 0.0.7
 * @category layers
 */
export const layerWith = (options: {
  readonly directory?: string | undefined
  readonly keep?: Keep | undefined
}): Layer.Layer<RunRecords, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    RunRecords,
    Effect.gen(function* () {
      // A folder that cannot be told is one that is not available, which each
      // use of the records says.
      const directory =
        options.directory === undefined
          ? yield* Effect.orElseSucceed(defaultDirectory(yield* Path.Path), () => Option.none())
          : Option.some(options.directory)
      return yield* make({ directory, keep: options.keep ?? defaultKeep })
    })
  ).pipe(Layer.provide(layerMac))

/**
 * Keeps records where the `comfy` command does: in `COMFY_RECORD_DIR`, or in
 * `effect-comfy/runs` in the user's folder for such data, which is
 * `$XDG_STATE_HOME` or `~/.local/state`, and `%LOCALAPPDATA%` on Windows.
 *
 * @since 0.0.7
 * @category layers
 */
export const layer: Layer.Layer<RunRecords, never, FileSystem.FileSystem | Path.Path> = layerWith({})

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
  Clock,
  Config,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Number,
  Option,
  Order,
  Path,
  type PlatformError,
  Result,
  Schema,
  String
} from "effect"
import { Mac, SecureRandom } from "effect/crypto"
import { Hex } from "effect/encoding"
import { secureRandom } from "../internal/random.ts"
import { type Mark, markPrefix } from "./internal/hiding.ts"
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
 * - `claim`: takes an id for a record to be saved, and says whether it could:
 *   not when there is a record with it, or someone took it before. Of several
 *   that claim an id at once, one gets it.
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
    readonly claim: (id: RunRecord.RunId) => Effect.Effect<boolean, RecordsUnavailable>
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

const extension = ".json"
const isRunId = Schema.is(RunRecord.RunId)

// The run whose file this is. Any other file in the folder is not ours.
const runOf = (file: string): Option.Option<RunRecord.RunId> =>
  String.endsWith(file, extension)
    ? Option.liftPredicate(String.slice(file, 0, -extension.length), (name) => isRunId(name))
    : Option.none()

const keyFile = "run-records.key"

// What a file is called until it is whole. Other programs use such names too.
const temporary = (name: string): string => `.${name}.tmp`
const isTemporary = (file: string): boolean =>
  Option.exists(
    String.match(file, /^\.(.+)\.tmp$/),
    ([, name = ""]) => Option.isSome(runOf(name)) || /^run-records\.key-[0-9a-f]{8}$/.test(name)
  )

// Longer than any write takes.
const abandonedAfterMs = 3_600_000

const keyBytes = 32
const keyId = new TextEncoder().encode("effect-comfy/records/key")

const markerOf = Effect.fnUntraced(function* (mac: Mac.Mac["Service"], bytes: Uint8Array) {
  const key = yield* Mac.key(Mac.hmacSha256, bytes)
  const digits = (data: Uint8Array, count: number) =>
    Effect.map(mac.sign(key, data), (signed) => String.slice(Hex.encode(signed), 0, count))
  const mark: Mark = (text) =>
    Effect.map(Effect.orDie(digits(new TextEncoder().encode(text), 12)), (marked) => `${markPrefix}${marked}`)
  return { id: yield* digits(keyId, 8), mark }
}, Effect.orDie)

const make = Effect.fnUntraced(function* (options: { readonly directory: Option.Option<string>; readonly keep: Keep }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const mac = yield* Mac.Mac
  const random = yield* secureRandom
  const { directory, keep } = options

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

  // The folder and its files are for their owner alone.
  const makeFolder = (at: string) => fs.makeDirectory(at, { recursive: true, mode: 0o700 })

  const writeWhole = (at: string, name: string, text: string) => {
    const unfinished = path.join(at, temporary(name))
    return Effect.onError(
      Effect.andThen(fs.writeFileString(unfinished, text, { mode: 0o600 }), fs.rename(unfinished, path.join(at, name))),
      () => Effect.ignore(fs.remove(unfinished, { force: true }))
    )
  }

  // None when there is no such file, or an empty one, as a full disk can leave
  // one. It fails for one that cannot be read or holds something else: that may
  // be someone's own, or a key that other records are marked with.
  const readKey = (at: string) =>
    fs.readFileString(path.join(at, keyFile)).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")),
      Effect.flatMap((text) =>
        String.isEmpty(text)
          ? Effect.succeedNone
          : Effect.asSome(
              Effect.fromOption(
                Option.filter(Result.getSuccess(Hex.decode(String.trim(text))), (bytes) => bytes.length === keyBytes)
              )
            )
      )
    )

  // Several runs can be the first at once: `link` lets one of them make the
  // key, since it never replaces a file, and the others read that one. An empty
  // file is replaced, and so is none at all, in a file system without links.
  const makeKey = Effect.fnUntraced(function* (at: string) {
    const bytes = yield* random.randomBytes(keyBytes)
    const unfinished = path.join(at, temporary(`${keyFile}-${Hex.encode(yield* random.randomBytes(4))}`))
    const file = path.join(at, keyFile)
    yield* makeFolder(at)
    return yield* Effect.gen(function* () {
      yield* fs.writeFileString(unfinished, Hex.encode(bytes), { mode: 0o600 })
      yield* Effect.ignore(fs.link(unfinished, file))
      if (Option.isNone(yield* readKey(at))) {
        yield* fs.rename(unfinished, file)
      }
      return Option.getOrElse(yield* readKey(at), () => bytes)
    }).pipe(Effect.ensuring(Effect.ignore(fs.remove(unfinished, { force: true }))))
  })

  const key = Effect.gen(function* () {
    const kept = yield* Effect.option(
      inFolder((at) =>
        Effect.flatMap(readKey(at), (found) =>
          Option.match(found, { onNone: () => makeKey(at), onSome: (bytes) => Effect.succeed(bytes) })
        )
      )
    )
    return Option.isSome(kept) ? kept.value : yield* random.randomBytes(keyBytes)
  })

  const ids = (at: string) =>
    Effect.map(fs.readDirectory(at), (files) =>
      Array.sort(Array.getSomes(Array.map(files, (file) => runOf(file))), Order.flip(Order.String))
    ).pipe(
      // Nothing has been recorded yet.
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Array.empty<RunRecord.RunId>()))
    )

  const fileOf = (at: string, id: RunRecord.RunId): string => path.join(at, `${id}${extension}`)

  // `wx` makes the file only when there is none, in one step. It is empty until
  // the record is saved over it.
  const claim = (at: string, id: RunRecord.RunId) =>
    Effect.andThen(
      makeFolder(at),
      fs.writeFileString(fileOf(at, id), "", { flag: "wx", mode: 0o600 }).pipe(
        Effect.as(true),
        Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false))
      )
    )

  // None for a file that was pruned after it was listed, or that only claims
  // its id. One that cannot be opened, as `sudo comfy run` can leave one, keeps
  // nobody from the others.
  const read = Effect.fnUntraced(function* (at: string, id: RunRecord.RunId) {
    const text = yield* fs.readFileString(fileOf(at, id)).pipe(
      Effect.map((content) => Option.liftPredicate(content, (written) => String.isNonEmpty(written))),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
      Effect.result
    )
    if (Result.isFailure(text)) {
      const unavailable = new RunRecord.UnreadableRecord({ reason: "unavailable" })
      return Option.some<Listed>({ id, record: Result.fail(unavailable) })
    }
    if (Option.isNone(text.success)) {
      return Option.none<Listed>()
    }
    return Option.some<Listed>({ id, record: yield* Effect.result(RunRecord.decode(text.success.value)) })
  })

  const readAll = (at: string, of: ReadonlyArray<RunRecord.RunId>) =>
    Effect.map(
      Effect.forEach(of, (id) => read(at, id), { concurrency: 8 }),
      (listed) => Array.getSomes(listed)
    )

  const prune = Effect.fnUntraced(function* (at: string) {
    const [kept, extra] = Array.splitAt(yield* ids(at), Math.max(1, keep.runs))
    const sizes = yield* Effect.forEach(
      kept,
      (id) =>
        Effect.map(Effect.option(fs.stat(fileOf(at, id))), (info) => ({
          id,
          size: Option.match(info, { onNone: () => 0, onSome: ({ size }) => globalThis.Number(size) })
        })),
      { concurrency: 8 }
    )
    const totals = Array.scan(sizes, 0, (total, { size }) => total + size)
    const tooLarge = Array.filter(sizes, (_, index) => index > 0 && (totals[index + 1] ?? 0) > keep.bytes)
    const old = yield* Effect.map(Clock.currentTimeMillis, (now) => now - abandonedAfterMs)
    const abandoned = yield* Effect.filter(
      Array.filter(yield* fs.readDirectory(at), (file) => isTemporary(file)),
      (file) =>
        Effect.map(Effect.option(fs.stat(path.join(at, file))), (info) =>
          Option.exists(
            Option.flatMap(info, ({ mtime }) => mtime),
            (written) => written.getTime() < old
          )
        )
    )
    yield* Effect.forEach(
      [
        ...Array.map([...extra, ...Array.map(tooLarge, ({ id }) => id)], (id) => fileOf(at, id)),
        ...Array.map(abandoned, (file) => path.join(at, file))
      ],
      // Another run may have removed it first.
      (file) => fs.remove(file, { force: true }),
      { concurrency: 8, discard: true }
    )
  })

  const inProgress = Effect.fnUntraced(function* (at: string) {
    const now = yield* DateTime.now
    const since = DateTime.toEpochMillis(now) - RunRecord.silentAfterMs
    const fresh = yield* Effect.filter(
      yield* ids(at),
      (id) =>
        Effect.map(Effect.option(fs.stat(fileOf(at, id))), (info) =>
          Option.exists(
            Option.flatMap(info, ({ mtime }) => mtime),
            (written) => written.getTime() >= since
          )
        ),
      { concurrency: 8 }
    )
    const listed = yield* readAll(at, fresh)
    return Array.filter(
      Array.getSomes(Array.map(listed, ({ record }) => Result.getSuccess(record))),
      (record) => RunRecord.statusOf(record, now) === "running"
    )
  })

  const find = Effect.fnUntraced(function* (at: string, run: string) {
    const all = yield* onDisk(ids(at))
    const missing = new RunNotFound({ run, directory: at })
    const readOne = (id: RunRecord.RunId) =>
      Effect.flatMap(onDisk(read(at, id)), (listed) =>
        Option.match(listed, {
          onNone: (): Effect.Effect<RunRecord.RunRecord, FindError> => Effect.fail(missing),
          onSome: ({ record }) => Effect.fromResult(record)
        })
      )
    const back = Option.flatMap(String.match(run, /^last(?:-(\d+))?$/), ([, count = "0"]) => Number.parse(count))
    if (Option.isSome(back)) {
      return yield* Option.match(Array.get(all, back.value), {
        onNone: () => Effect.fail(missing),
        onSome: (id) => readOne(id)
      })
    }
    if (String.isEmpty(run)) {
      return yield* missing
    }
    const matches = Array.filter(all, (id) => String.includes(id, run))
    if (matches.length > 1) {
      return yield* new AmbiguousRun({ run, matches })
    }
    const [match] = matches
    if (match !== undefined) {
      return yield* readOne(match)
    }
    const listed = yield* onDisk(readAll(at, all))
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
    marker: Effect.flatMap(key, (bytes) => markerOf(mac, bytes)),
    claim: (id) => inFolder((at) => onDisk(claim(at, id))),
    save: (record) =>
      inFolder((at) =>
        Effect.flatMap(Effect.orDie(RunRecord.encode(record)), (text) =>
          onDisk(Effect.andThen(makeFolder(at), writeWhole(at, `${record.id}${extension}`, text)))
        )
      ),
    prune: inFolder((at) => onDisk(prune(at))),
    recent: (limit) => inFolder((at) => onDisk(Effect.flatMap(ids(at), (all) => readAll(at, Array.take(all, limit))))),
    inProgress: inFolder((at) => onDisk(inProgress(at))),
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

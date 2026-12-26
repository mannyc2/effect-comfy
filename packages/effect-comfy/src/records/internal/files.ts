/**
 * The files of a folder of records: what each is called, how one is written so
 * that nobody sees it half done, and which are removed. Any file with another
 * name is someone else's, and left alone.
 */
import { Array, Clock, DateTime, Effect, FileSystem, Option, Order, Path, Result, Schema, String } from "effect"
import * as RunRecord from "../RunRecord.ts"
import type { Keep, Listed } from "../RunRecords.ts"

/** What the hidden texts of the records are marked with. */
export const keyFile = "run-records.key"

const extension = ".json"
const nameOf = (id: RunRecord.RunId): string => `${id}${extension}`

const isRunId = Schema.is(RunRecord.RunId)
const runOf = (file: string): Option.Option<RunRecord.RunId> =>
  String.endsWith(file, extension)
    ? Option.liftPredicate(String.slice(file, 0, -extension.length), (name) => isRunId(name))
    : Option.none()

/** What a file is called until it is whole. */
export const temporary = (name: string): string => `.${name}.tmp`

// Other programs use such names too.
const isTemporary = (file: string): boolean =>
  Option.exists(
    String.match(file, /^\.(.+)\.tmp$/),
    ([, name = ""]) => Option.isSome(runOf(name)) || /^run-records\.key-[0-9a-f]{8}$/.test(name)
  )

// Longer than any write takes.
const abandonedAfterMs = 3_600_000

const concurrency = 8

export const makeFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  // The folder and its files are for their owner alone.
  const makeFolder = (at: string) => fs.makeDirectory(at, { recursive: true, mode: 0o700 })

  const write = (at: string, id: RunRecord.RunId, text: string) => {
    const unfinished = path.join(at, temporary(nameOf(id)))
    return Effect.andThen(
      makeFolder(at),
      Effect.onError(
        Effect.andThen(
          fs.writeFileString(unfinished, text, { mode: 0o600 }),
          fs.rename(unfinished, path.join(at, nameOf(id)))
        ),
        () => Effect.ignore(fs.remove(unfinished, { force: true }))
      )
    )
  }

  /** The runs that have a record, newest first. */
  const ids = (at: string) =>
    Effect.map(fs.readDirectory(at), (files) =>
      Array.sort(Array.getSomes(Array.map(files, (file) => runOf(file))), Order.flip(Order.String))
    ).pipe(
      // Nothing has been recorded yet.
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Array.empty<RunRecord.RunId>()))
    )

  /**
   * One record. None for a file that was pruned after it was listed. One that
   * cannot be opened, as `sudo comfy run` can leave one, keeps nobody from the
   * others.
   */
  const read = (at: string, id: RunRecord.RunId): Effect.Effect<Option.Option<Listed>> =>
    Effect.map(fs.readFileString(path.join(at, nameOf(id))), (text) => Option.some(RunRecord.decode(text))).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
      Effect.orElseSucceed(() => Option.some(Effect.fail(new RunRecord.UnreadableRecord({ reason: "unavailable" })))),
      Effect.flatMap((found) =>
        Effect.transposeOption(
          Option.map(found, (decoding) => Effect.map(Effect.result(decoding), (record) => ({ id, record })))
        )
      )
    )

  const readAll = (at: string, of: ReadonlyArray<RunRecord.RunId>) =>
    Effect.map(
      Effect.forEach(of, (id) => read(at, id), { concurrency }),
      (listed) => Array.getSomes(listed)
    )

  // None for a file that is gone by now.
  const infoOf = (at: string, file: string) => Effect.option(fs.stat(path.join(at, file)))
  const writtenAt = (at: string, file: string) =>
    Effect.map(infoOf(at, file), (info) =>
      Option.map(
        Option.flatMap(info, ({ mtime }) => mtime),
        (time) => time.getTime()
      )
    )

  /** Removes the oldest records beyond what is kept, and what a killed program did not finish writing. */
  const prune = Effect.fnUntraced(function* (at: string, keep: Keep) {
    const all = yield* ids(at)
    const sizes = yield* Effect.forEach(
      Array.take(all, keep.runs),
      (id) =>
        Effect.map(infoOf(at, nameOf(id)), (info) =>
          Option.match(info, { onNone: () => 0, onSome: ({ size }) => globalThis.Number(size) })
        ),
      { concurrency }
    )
    const totals = Array.drop(
      Array.scan(sizes, 0, (total, size) => total + size),
      1
    )
    const kept = Array.countBy(totals, (total) => total <= keep.bytes)
    const old = (yield* Clock.currentTimeMillis) - abandonedAfterMs
    const abandoned = yield* Effect.filter(
      Array.filter(yield* fs.readDirectory(at), (file) => isTemporary(file)),
      (file) => Effect.map(writtenAt(at, file), (written) => Option.exists(written, (time) => time < old)),
      { concurrency }
    )
    yield* Effect.forEach(
      [...Array.map(Array.drop(all, Math.max(1, kept)), (id) => nameOf(id)), ...abandoned],
      // Another run may have removed it first.
      (file) => fs.remove(path.join(at, file), { force: true }),
      { concurrency, discard: true }
    )
  })

  /** The records of the runs that are followed now. */
  const inProgress = Effect.fnUntraced(function* (at: string) {
    const now = yield* DateTime.now
    const since = DateTime.toEpochMillis(now) - RunRecord.silentAfterMs
    // Most files are of runs that ended long ago, so only the time of theirs is read.
    const fresh = yield* Effect.filter(
      yield* ids(at),
      (id) => Effect.map(writtenAt(at, nameOf(id)), (written) => Option.exists(written, (time) => time >= since)),
      { concurrency }
    )
    return Array.filter(
      Array.getSomes(Array.map(yield* readAll(at, fresh), ({ record }) => Result.getSuccess(record))),
      (record) => RunRecord.statusOf(record, now) === "running"
    )
  })

  return { ids, inProgress, makeFolder, prune, read, readAll, write }
})

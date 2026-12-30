/** Records kept in a folder of the test's own, for the tests of `effect-comfy/records`. */
import { NodeServices } from "@effect/platform-node"
import { Array, ConfigProvider, Effect, FileSystem, Layer, Path, PlatformError, Schedule, Stream } from "effect"
import { TestClock } from "effect/testing"
import type { ComfySchema } from "../../src/index.ts"
import { RunRecord, RunRecorder, RunRecords } from "../../src/records/index.ts"

/** An empty folder, and the records in it. */
export const folderThatKeeps = (keep?: RunRecords.Keep) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return RunRecords.layerWith({ directory: yield* fs.makeTempDirectoryScoped(), keep })
    })
  ).pipe(Layer.provideMerge(NodeServices.layer))
export const Folder = folderThatKeeps()

/** Builds `layer` anew, for a test that needs more than one of a kind. */
export const buildNew = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  Effect.gen(function* () {
    return yield* Layer.buildWithMemoMap(layer, yield* Layer.makeMemoMap, yield* Effect.scope)
  })

/** Runs `effect` in what `layer` builds anew. */
export const provideNew = <A, E, R, Provided, LayerError, Needed>(
  effect: Effect.Effect<A, E, R>,
  layer: Layer.Layer<Provided, LayerError, Needed>
) => Effect.scoped(Effect.flatMap(buildNew(layer), (context) => Effect.provide(effect, context)))

/**
 * `RunRecords.layer` in an environment of these variables alone. The test's
 * own would lead to the records of whoever runs the tests.
 */
export const layerIn = (variables: Readonly<Record<string, string>>) =>
  RunRecords.layer.pipe(
    Layer.provide([NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromUnknown(variables))])
  )

/** The folder's path. */
export const directory = Effect.flatMap(RunRecords.RunRecords, (records) => Effect.fromOption(records.directory)).pipe(
  Effect.orDie
)

/** The records of the same folder, through a file system that differs in `changes`. */
export const through = (
  changes: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
  keep?: RunRecords.Keep
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return RunRecords.layerWith({ directory: yield* directory, keep }).pipe(
        Layer.provide(Layer.merge(Layer.succeed(FileSystem.FileSystem, { ...fs, ...changes(fs) }), Path.layer))
      )
    })
  )

/** What a file system fails with when the disk is full. */
export const full = PlatformError.systemError({
  _tag: "Unknown",
  module: "FileSystem",
  method: "writeFileString",
  description: "ENOSPC: no space left on device, write"
})

/** The path of a file in the folder. */
export const pathOf = (name: string) =>
  Effect.gen(function* () {
    return (yield* Path.Path).join(yield* directory, name)
  })

/** The names of the files in the folder. */
export const files = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).readDirectory(yield* directory)
})

export const readFile = (name: string) =>
  Effect.gen(function* () {
    return yield* (yield* FileSystem.FileSystem).readFileString(yield* pathOf(name))
  })

export const writeFile = (name: string, text: string) =>
  Effect.gen(function* () {
    yield* (yield* FileSystem.FileSystem).writeFileString(yield* pathOf(name), text)
  })

export const keyFile = "run-records.key"

/** The text of every record in the folder. */
export const texts = Effect.flatMap(files, (names) =>
  Effect.forEach(
    Array.filter(names, (name) => name !== keyFile),
    (name) => readFile(name)
  )
)

/** How the run of a finished record ended. */
export const endOf = (record: RunRecord.RunRecord): RunRecord.Status => RunRecord.statusOf(record, record.writtenAt)

/** The record of the run that started last. */
export const newest = Effect.flatMap(RunRecords.RunRecords, (records) => records.find("last"))

/** Runs `events` to their end, however they end, and reads the record they left. */
export const recordOf = <E, R>(
  events: Stream.Stream<ComfySchema.RunEvent, E, R>,
  options: RunRecorder.Options = {}
): Effect.Effect<RunRecord.RunRecord, RunRecords.FindError, R | RunRecords.RunRecords> =>
  Effect.gen(function* () {
    // The order of the records is that of when they started.
    yield* TestClock.adjust("1 second")
    yield* Effect.exit(Stream.runDrain(RunRecorder.record(events, options)))
    return yield* newest
  })

// The disk takes real time, whatever the test's clock says.
const moment = TestClock.withLive(Effect.sleep("2 millis"))

const tenth = Effect.andThen(moment, TestClock.adjust("100 millis"))

/** Runs `effect` while the test's clock goes on, a tenth of a second at a time. */
export const asTimePasses = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.raceFirst(effect, Effect.forever(tenth))

/** Lets so many seconds go by on the test's clock, a tenth at a time. */
export const pass = (seconds: number) => Effect.repeat(tenth, { times: 10 * seconds })

/** The newest record, once it is as `isReady` says. */
export const recordWhen = (isReady: (record: RunRecord.RunRecord) => boolean) =>
  newest.pipe(
    Effect.filterOrFail(
      (record) => isReady(record),
      () => "not yet" as const
    ),
    Effect.retry({ times: 500, schedule: Schedule.spaced("2 millis") }),
    TestClock.withLive
  )

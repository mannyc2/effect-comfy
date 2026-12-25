/** The folder of records: what it keeps, what it reads, and several programs that use it at once. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  ConfigProvider,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Result,
  Stream,
  String
} from "effect"
import { RunRecord, RunRecorder, RunRecords } from "../../src/records/index.ts"
import { ComfySchema } from "../../src/index.ts"
import { promptId } from "../reported.ts"
import { directory, endOf, environment, Folder, provideNew, recordOf } from "./recording.ts"

const { RunEvent } = ComfySchema

const idAt = (second: number, digits = "000000") =>
  RunRecord.RunId.make(`20260314-1509${String.padStart(`${second}`, 2, "0")}000-${digits}`)

const recordAt = (id: RunRecord.RunId, more: Partial<RunRecord.RunRecord> = {}): RunRecord.RunRecord => ({
  version: 1,
  id,
  startedAt: DateTime.makeUnsafe(0),
  writtenAt: DateTime.makeUnsafe(0),
  key: "00000000",
  cached: [],
  nodes: {},
  turns: [],
  ...more
})

const ids = Effect.flatMap(RunRecords.RunRecords, (records) =>
  Effect.map(records.recent(1_000), (listed) => Array.map(listed, ({ id }) => id))
)

layer(Folder, { buildPerTest: true })("the records of a folder", (it) => {
  it.effect("lists the newest first, and finds one by its place, its id or its prompt", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      assert.deepStrictEqual(yield* records.recent(10), [])
      const [first, second, third] = [idAt(1, "aaaaaa"), idAt(2, "bbbbbb"), idAt(3, "aabbbb")]
      yield* records.save(recordAt(second, { promptId }))
      yield* records.save(recordAt(first))
      yield* records.save(recordAt(third))
      assert.deepStrictEqual(yield* ids, [third, second, first])
      assert.lengthOf(yield* records.recent(2), 2)

      const found = (run: string) => Effect.map(records.find(run), ({ id }) => id)
      assert.strictEqual(yield* found("last"), third)
      assert.strictEqual(yield* found("last-2"), first)
      assert.strictEqual(yield* found("aaaaaa"), first)
      assert.strictEqual(yield* found(second), second)
      assert.strictEqual(yield* found(String.slice(promptId, 0, 8)), second)

      const at = yield* directory
      for (const run of ["last-3", "cccccc", ""]) {
        assert.deepStrictEqual(yield* Effect.flip(found(run)), new RunRecords.RunNotFound({ run, directory: at }))
      }
      assert.deepStrictEqual(
        yield* Effect.flip(found("bbbb")),
        new RunRecords.AmbiguousRun({ run: "bbbb", matches: [third, second] })
      )
    })
  )

  it.effect("tells a record that is damaged, of a newer version or cannot be opened, and reads the others", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* directory
      yield* records.save(recordAt(idAt(1)))
      yield* fs.writeFileString(path.join(at, `${idAt(2)}.json`), '{"version":1,"id":"2026')
      yield* fs.writeFileString(path.join(at, `${idAt(3)}.json`), '{"version":2,"runs":[]}')
      yield* fs.writeFileString(path.join(at, `${idAt(4)}.json`), "")
      yield* fs.makeDirectory(path.join(at, `${idAt(5)}.json`))
      yield* fs.writeFileString(path.join(at, "notes.txt"), "not ours")
      const listed = yield* records.recent(10)
      assert.deepStrictEqual(
        Array.map(listed, ({ record }) =>
          Result.match(record, { onFailure: ({ reason }) => reason, onSuccess: () => "read" })
        ),
        ["unavailable", "damaged", "newer", "damaged", "read"]
      )
      assert.strictEqual(
        (yield* Effect.flip(records.find("last-2"))).message,
        "A newer version of effect-comfy wrote this run record. Update to read it."
      )
    })
  )

  it.effect("is not damaged by many runs at once, which all use one key", () =>
    Effect.gen(function* () {
      const events = Stream.fromIterable([
        RunEvent.cases.Queued.make({ promptId, queueNumber: 1 }),
        RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
      ])
      const at = yield* directory
      const workflow = { "6": { class_type: "CLIPTextEncode", inputs: { text: "a cat" } } }
      // Each with a layer of its own, as separate programs have.
      yield* Effect.forEach(
        Array.range(1, 25),
        () =>
          provideNew(
            Stream.runDrain(RunRecorder.record(events, { workflow })),
            RunRecords.layerWith({ directory: at })
          ),
        { concurrency: 25 }
      )
      const listed = yield* (yield* RunRecords.RunRecords).recent(100)
      const read = Array.getSomes(Array.map(listed, ({ record }) => Result.getSuccess(record)))
      assert.lengthOf(read, 25)
      assert.deepStrictEqual(Array.dedupe(Array.map(read, (record) => endOf(record))), ["succeeded"])
      assert.lengthOf(Array.dedupe(Array.map(read, ({ workflow: nodes }) => nodes?.["6"]?.inputs.text)), 1)
      const files = yield* (yield* FileSystem.FileSystem).readDirectory(at)
      assert.lengthOf(files, 26)
    })
  )

  it.effect("gives an id to one of those that claim it at once, and to nobody when it has a record", () =>
    Effect.gen(function* () {
      const { claim, save } = yield* RunRecords.RunRecords
      const claims = yield* Effect.forEach(Array.range(1, 10), () => claim(idAt(1)), { concurrency: 10 })
      assert.deepStrictEqual(
        Array.filter(claims, (got) => got),
        [true]
      )
      // There is nothing to read until its record is saved.
      assert.deepStrictEqual(yield* ids, [])
      yield* save(recordAt(idAt(1)))
      assert.deepStrictEqual(yield* ids, [idAt(1)])
      assert.isFalse(yield* claim(idAt(1)))
    })
  )

  it.effect("uses the key that another run makes at the same time", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* directory
      const theirs = String.repeat("ab", 32)
      // The other run's key is there once this one, which found none, writes its own.
      const late: FileSystem.FileSystem = {
        ...fs,
        writeFileString: (file, text, options) =>
          Effect.andThen(
            String.includes(file, "key-") ? fs.writeFileString(path.join(at, "run-records.key"), theirs) : Effect.void,
            fs.writeFileString(file, text, options)
          )
      }
      const Late = RunRecords.layerWith({ directory: at }).pipe(
        Layer.provide(Layer.merge(Layer.succeed(FileSystem.FileSystem, late), Path.layer))
      )
      const { key } = yield* provideNew(recordOf(Stream.empty), Late)
      assert.strictEqual(yield* fs.readFileString(path.join(at, "run-records.key")), theirs)
      assert.strictEqual((yield* recordOf(Stream.empty)).key, key)
      assert.sameMembers(
        Array.filter(yield* fs.readDirectory(at), (file) => String.includes(file, "key")),
        ["run-records.key"]
      )
    })
  )

  it.effect("replaces no file that holds something else, and marks with a key used once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* directory
      const own = { "run-records.key": "not a key of ours", key: "-----BEGIN PRIVATE KEY-----" }
      yield* Effect.forEach(Record.toEntries(own), ([name, text]) => fs.writeFileString(path.join(at, name), text))
      const { key } = yield* recordOf(Stream.empty)
      assert.notStrictEqual((yield* recordOf(Stream.empty)).key, key)
      for (const [name, text] of Record.toEntries(own)) {
        assert.strictEqual(yield* fs.readFileString(path.join(at, name)), text)
      }
      // Two records, and nothing left over of the keys.
      assert.lengthOf(yield* fs.readDirectory(at), 4)
    })
  )

  it.effect("replaces a key that a full disk left empty", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* directory
      yield* fs.writeFileString(path.join(at, "run-records.key"), "")
      const { key } = yield* recordOf(Stream.empty)
      assert.strictEqual((yield* recordOf(Stream.empty)).key, key)
      assert.strictEqual(String.length(yield* fs.readFileString(path.join(at, "run-records.key"))), 64)
    })
  )
})

const kept = (keep: RunRecords.Keep) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return RunRecords.layerWith({ directory: yield* fs.makeTempDirectoryScoped(), keep })
    })
  ).pipe(Layer.provideMerge(NodeServices.layer))

layer(Layer.empty)("what a folder keeps", (it) => {
  it.effect("is the newest runs", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      yield* Effect.forEach(Array.range(1, 5), (second) => records.save(recordAt(idAt(second))))
      yield* records.prune
      assert.deepStrictEqual(yield* ids, [idAt(5), idAt(4), idAt(3)])
    }).pipe((test) => provideNew(test, kept({ runs: 3, bytes: 1_000_000 })))
  )

  it.effect("is no more than its size allows, but the newest", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      const large = { cached: Array.makeBy(1_000, (id) => `${id}`) }
      yield* Effect.forEach(Array.range(1, 4), (second) => records.save(recordAt(idAt(second), large)))
      yield* records.prune
      assert.deepStrictEqual(yield* ids, [idAt(4), idAt(3)])
      yield* records.save(recordAt(idAt(5), { cached: Array.makeBy(10_000, (id) => `${id}`) }))
      yield* records.prune
      assert.deepStrictEqual(yield* ids, [idAt(5)])
    }).pipe((test) => provideNew(test, kept({ runs: 100, bytes: 16_000 })))
  )

  it.effect("is pruned by each run that is recorded", () =>
    Effect.gen(function* () {
      yield* Effect.forEach(Array.range(1, 4), () => recordOf(Stream.empty))
      assert.lengthOf(yield* ids, 2)
    }).pipe((test) => provideNew(test, kept({ runs: 2, bytes: 1_000_000 })))
  )
})

// These compare with the time of a file, which is the computer's.
const realTime = { excludeTestServices: true }

layer(kept({ runs: 1, bytes: 1 }), realTime)("pruning", (it) => {
  it.effect("removes what a killed program did not finish writing, but no file of someone else", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const at = yield* directory
      const hoursAgo = DateTime.toDateUtc(DateTime.subtract(yield* DateTime.now, { hours: 2 }))
      const theirs = [".notes.tmp", ".key-0011aabb.tmp", ".run-records.key.tmp", "notes.txt"]
      for (const name of [`.${idAt(1)}.json.tmp`, ".run-records.key-0011aabb.tmp", ...theirs]) {
        yield* fs.writeFileString(path.join(at, name), "")
        yield* fs.utimes(path.join(at, name), hoursAgo, hoursAgo)
      }
      yield* fs.writeFileString(path.join(at, `.${idAt(2)}.json.tmp`), "being written")
      yield* (yield* RunRecords.RunRecords).prune
      assert.sameMembers(yield* fs.readDirectory(at), [...theirs, `.${idAt(2)}.json.tmp`])
    })
  )
})

layer(Folder, realTime)("the runs in progress", (it) => {
  it.effect("are those whose records are still written", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      const writtenAt = yield* DateTime.now
      yield* records.save(recordAt(idAt(1), { writtenAt }))
      yield* records.save(recordAt(idAt(2), { writtenAt, outcome: { _tag: "Stopped" } }))
      yield* records.save(recordAt(idAt(3)))
      assert.deepStrictEqual(
        Array.map(yield* records.inProgress, ({ id }) => id),
        [idAt(1)]
      )
    })
  )
})

const layerIn = (variables: Record<string, string>) =>
  RunRecords.layer.pipe(Layer.provide([NodeServices.layer, ConfigProvider.layer(environment(variables))]))

const folderIn = (variables: Record<string, string>) =>
  provideNew(
    Effect.map(RunRecords.RunRecords, (records) => Option.getOrUndefined(records.directory)),
    layerIn(variables)
  )

layer(Layer.empty)("the folder of `layer`", (it) => {
  it.effect("is the user's folder for such data, unless COMFY_RECORD_DIR names another", () =>
    Effect.gen(function* () {
      const home = { HOME: "/home/someone" }
      assert.strictEqual(yield* folderIn(home), "/home/someone/.local/state/effect-comfy/runs")
      assert.strictEqual(yield* folderIn({ ...home, XDG_STATE_HOME: "/state" }), "/state/effect-comfy/runs")
      // The XDG specification has a path that is not absolute ignored.
      assert.strictEqual(
        yield* folderIn({ ...home, XDG_STATE_HOME: "state" }),
        "/home/someone/.local/state/effect-comfy/runs"
      )
      assert.strictEqual(yield* folderIn({ ...home, COMFY_RECORD_DIR: "/records" }), "/records")
      assert.strictEqual(
        yield* folderIn({ ...home, COMFY_RECORD_DIR: "" }),
        "/home/someone/.local/state/effect-comfy/runs"
      )
      assert.isUndefined(yield* folderIn({}))
    })
  )

  it.effect("says so when none is known", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      assert.include((yield* Effect.flip(records.recent(1))).message, "Set COMFY_RECORD_DIR")
    }).pipe((test) => provideNew(test, layerIn({})))
  )
})

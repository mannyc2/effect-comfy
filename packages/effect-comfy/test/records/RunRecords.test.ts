/** What a folder of records gives: its runs, the one that is asked for, and why a file cannot be read. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, FileSystem, Option, Result, Stream, String } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { RunRecord, RunRecorder, RunRecords } from "../../src/records/index.ts"
import { promptId } from "../reported.ts"
import { directory, endOf, files, Folder, layerIn, pathOf, full, provideNew, through, writeFile } from "./recording.ts"
import { begun, idAt } from "./runs.ts"

const { RunEvent } = ComfySchema

const idsOf = (listed: ReadonlyArray<{ readonly id: RunRecord.RunId }>) => Array.map(listed, ({ id }) => id)

const [first, second, third] = [idAt(1, "aaaaaa"), idAt(2, "bbbbbb"), idAt(3, "aabbbb")]
const saved = Effect.gen(function* () {
  const records = yield* RunRecords.RunRecords
  yield* records.save(begun(second, { promptId }))
  yield* records.save(begun(first))
  yield* records.save(begun(third))
  return records
})

/** Why a use of the records failed. */
const why = <A>(use: (records: RunRecords.RunRecords["Service"]) => Effect.Effect<A, RunRecords.FindError>) =>
  Effect.orDie(Effect.flip(Effect.flatMap(RunRecords.RunRecords, (records) => use(records))))

layer(Folder, { buildPerTest: true })("the records of a folder", (it) => {
  it.effect("are none before the first run", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      const at = yield* directory
      yield* (yield* FileSystem.FileSystem).remove(at)
      assert.deepStrictEqual([yield* records.recent(10), yield* records.inProgress], [[], []])
      assert.deepStrictEqual(
        yield* Effect.flip(records.find("last")),
        new RunRecords.RunNotFound({ run: "last", directory: at })
      )
    })
  )

  it.effect("are listed newest first, as many as asked for", () =>
    Effect.gen(function* () {
      const records = yield* saved
      assert.deepStrictEqual(idsOf(yield* records.recent(10)), [third, second, first])
      assert.deepStrictEqual(idsOf(yield* records.recent(2)), [third, second])
    })
  )

  it.effect("have one of each run, as it was written last", () =>
    Effect.gen(function* () {
      const records = yield* saved
      const later = begun(second, { promptId, ended: 900 })
      yield* records.save(later)
      assert.deepStrictEqual(yield* records.find(second), later)
      assert.lengthOf(yield* files, 3)
    })
  )

  it.effect.each<readonly [run: string, id: RunRecord.RunId]>([
    ["last", third],
    ["last-0", third],
    ["last-2", first],
    ["aaaaaa", first],
    ["150902", second],
    [second, second],
    [String.slice(promptId, 0, 8), second],
    [promptId, second]
  ])("are found by %s", ([run, id]) =>
    Effect.gen(function* () {
      assert.strictEqual((yield* (yield* saved).find(run)).id, id)
    })
  )

  it.effect.each<readonly [run: string]>([["last-3"], ["last-"], ["cccccc"], [String.slice(promptId, 4)], [""]])(
    "are not found by '%s'",
    ([run]) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip((yield* saved).find(run))
        assert.deepStrictEqual(error, new RunRecords.RunNotFound({ run, directory: yield* directory }))
        assert.include(error.message, `matches "${run}"`)
      })
  )

  it.effect("are not told apart by what two of them have", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip((yield* saved).find("bbbb"))
      assert.deepStrictEqual(error, new RunRecords.AmbiguousRun({ run: "bbbb", matches: [third, second] }))
      assert.strictEqual(error.message, `"bbbb" matches 2 runs: ${third}, ${second}`)
      const matches = Array.makeBy(7, (at) => idAt(at))
      assert.strictEqual(
        new RunRecords.AmbiguousRun({ run: "2026", matches }).message,
        `"2026" matches 7 runs: ${Array.join(Array.take(matches, 5), ", ")}`
      )
    })
  )

  it.effect("are read though another program removes some of them meanwhile", () =>
    Effect.gen(function* () {
      yield* saved
      const gone = [idAt(0), idAt(9)]
      const listing = through((fs) => ({
        readDirectory: (at) =>
          Effect.map(fs.readDirectory(at), (names) => [...names, ...Array.map(gone, (id) => `${id}.json`)])
      }))
      const [listed, error] = yield* provideNew(
        Effect.flatMap(RunRecords.RunRecords, (records) =>
          Effect.all([records.recent(10), Effect.flip(records.find("last"))])
        ),
        listing
      )
      assert.deepStrictEqual(idsOf(listed), [third, second, first])
      assert.deepStrictEqual(error, new RunRecords.RunNotFound({ run: "last", directory: yield* directory }))
    })
  )

  it.effect("are left as they were by a write that fails", () =>
    Effect.gen(function* () {
      const records = yield* saved
      const Full = through((fs) => ({
        // As much as there was room for.
        writeFileString: (path, text, options) =>
          Effect.andThen(fs.writeFileString(path, String.slice(text, 0, 9), options), Effect.fail(full))
      }))
      const again = begun(second, { promptId, ended: 900 })
      const error = yield* provideNew(
        why(({ save }) => save(again)),
        Full
      )
      assert.include(error.message, "no space left on device")
      assert.deepStrictEqual(yield* records.find(second), begun(second, { promptId }))
      assert.lengthOf(yield* files, 3)
    })
  )

  it.effect("say of each file that cannot be read why, and give the others", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      yield* records.save(begun(idAt(1), { promptId }))
      yield* writeFile(`${idAt(2)}.json`, '{"version":1,"id":"2026')
      yield* writeFile(`${idAt(3)}.json`, '{"version":2,"runs":[]}')
      yield* (yield* FileSystem.FileSystem).makeDirectory(yield* pathOf(`${idAt(4)}.json`))
      yield* Effect.forEach(["notes.txt", "notes.json", `${idAt(5)}.back`, `.${idAt(6)}.json.tmp`], (name) =>
        writeFile(name, "not ours")
      )
      assert.deepStrictEqual(
        Array.map(yield* records.recent(10), ({ id, record }) => [
          id,
          Result.match(record, { onFailure: ({ reason }) => reason, onSuccess: () => "read" })
        ]),
        [
          [idAt(4), "unavailable"],
          [idAt(3), "newer"],
          [idAt(2), "damaged"],
          [idAt(1), "read"]
        ]
      )
      assert.deepStrictEqual(
        yield* Effect.flip(records.find("last-1")),
        new RunRecord.UnreadableRecord({ reason: "newer" })
      )
      // Those that cannot be read keep nobody from finding one by its prompt.
      assert.strictEqual((yield* records.find(promptId)).id, idAt(1))
    })
  )

  it.effect("are whole when many programs write there at once, and all are marked with one key", () =>
    Effect.gen(function* () {
      const at = yield* directory
      const workflow = { "6": { class_type: "CLIPTextEncode", inputs: { text: "a cat" } } }
      const events = Stream.make(
        RunEvent.cases.Queued.make({ promptId, queueNumber: 1 }),
        RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
      )
      // Each with a layer of its own, as separate programs have.
      const program = provideNew(
        Stream.runDrain(RunRecorder.record(events, { workflow })),
        RunRecords.layerWith({ directory: at })
      )
      yield* Effect.replicateEffect(program, 25, { concurrency: 25 })
      const listed = yield* (yield* RunRecords.RunRecords).recent(100)
      const read = Array.getSomes(Array.map(listed, ({ record }) => Result.getSuccess(record)))
      assert.lengthOf(read, 25)
      assert.deepStrictEqual(Array.dedupe(Array.map(read, (record) => endOf(record))), ["succeeded"])
      assert.lengthOf(Array.dedupe(Array.map(read, ({ workflow: nodes }) => nodes?.["6"]?.inputs.text)), 1)
      assert.lengthOf(yield* files, 26)
    })
  )
})

// The time of a file is the computer's, not the test's.
layer(Folder, { excludeTestServices: true })("the runs in progress", (it) => {
  it.effect("are those without an end whose records are still written", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      const fs = yield* FileSystem.FileSystem
      const writtenAt = yield* DateTime.now
      yield* records.save(begun(idAt(1), { writtenAt }))
      yield* records.save(begun(idAt(2), { writtenAt, outcome: { _tag: "Stopped" } }))
      yield* records.save(begun(idAt(3)))
      // The files of old runs are not even opened.
      const old = DateTime.toDateUtc(DateTime.subtract(writtenAt, { minutes: 1 }))
      yield* records.save(begun(idAt(4), { writtenAt }))
      yield* fs.utimes(yield* pathOf(`${idAt(4)}.json`), old, old)
      assert.deepStrictEqual(idsOf(yield* records.inProgress), [idAt(1)])
    })
  )
})

const folderIn = (variables: Readonly<Record<string, string>>) =>
  provideNew(
    Effect.map(RunRecords.RunRecords, (records) => Option.getOrUndefined(records.directory)),
    layerIn(variables)
  )

const uses: ReadonlyArray<
  readonly [name: string, error: Effect.Effect<RunRecords.FindError, never, RunRecords.RunRecords>]
> = [
  ["recent", why((records) => records.recent(1))],
  ["inProgress", why((records) => records.inProgress)],
  ["find", why((records) => records.find("last"))],
  ["save", why((records) => records.save(begun(idAt(1))))],
  ["prune", why((records) => records.prune)]
]

layer(NodeServices.layer)("the folder of `layer`", (it) => {
  const home = { HOME: "/home/someone" }
  const inHome = "/home/someone/.local/state/effect-comfy/runs"

  it.effect.each<readonly [variables: Readonly<Record<string, string>>, folder: string | undefined]>([
    [home, inHome],
    [{ ...home, XDG_STATE_HOME: "/state" }, "/state/effect-comfy/runs"],
    // The XDG specification has a path that is not absolute ignored.
    [{ ...home, XDG_STATE_HOME: "state" }, inHome],
    [{ ...home, LOCALAPPDATA: "/appdata" }, "/appdata/effect-comfy/runs"],
    [{ ...home, XDG_STATE_HOME: "/state", LOCALAPPDATA: "/appdata" }, "/state/effect-comfy/runs"],
    [{ ...home, COMFY_RECORD_DIR: "/records" }, "/records"],
    [{ ...home, COMFY_RECORD_DIR: "/records/../others" }, "/others"],
    [{ ...home, COMFY_RECORD_DIR: "" }, inHome],
    [{}, undefined]
  ])("for %j is %s", ([variables, folder]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* folderIn(variables), folder)
    })
  )

  it.effect.each(uses)("is asked for by `%s` when none is known", ([, error]) =>
    Effect.gen(function* () {
      const reason = "no home folder is known. Set COMFY_RECORD_DIR to one."
      assert.deepStrictEqual(yield* provideNew(error, layerIn({})), new RunRecords.RecordsUnavailable({ reason }))
    })
  )

  it.effect.each(uses)("is said by `%s` to be none when a file is in its place", ([, error]) =>
    Effect.gen(function* () {
      const file = yield* (yield* FileSystem.FileSystem).makeTempFileScoped()
      const Records = RunRecords.layerWith({ directory: file })
      const { message } = yield* provideNew(error, Records)
      assert.include(message, `The run records in ${file} are not available: `)
    })
  )
})

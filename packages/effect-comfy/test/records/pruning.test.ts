/** What a folder of records keeps, and what it removes. */
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, FileSystem, Stream } from "effect"
import { type RunRecord, RunRecords } from "../../src/records/index.ts"
import { files, folderThatKeeps, pathOf, provideNew, recordOf, through, writeFile } from "./recording.ts"
import { begun, idAt } from "./runs.ts"

const kilobyte = 1_000
const megabyte = 1_000_000

// About as many bytes as this in its file.
const ofSize = (bytes: number): Partial<RunRecord.RunRecord> => ({ cached: Array.makeBy(bytes / 4, () => "1") })

/** The seconds in which the runs started that are left, of those that took this many bytes, the first one first. */
const left = (sizes: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const records = yield* RunRecords.RunRecords
    yield* Effect.forEach(sizes, (bytes, index) => records.save(begun(idAt(index + 1), ofSize(bytes))))
    yield* records.prune
    return Array.map(yield* records.recent(100), ({ id }) => id)
  })

layer(folderThatKeeps())("a folder of records", (it) => {
  it.effect.each<
    readonly [name: string, keep: RunRecords.Keep, sizes: ReadonlyArray<number>, seconds: ReadonlyArray<number>]
  >([
    ["the newest runs", { runs: 3, bytes: megabyte }, [100, 100, 100, 100, 100], [5, 4, 3]],
    ["no more than its size allows", { runs: 100, bytes: 9 * kilobyte }, Array.replicate(4 * kilobyte, 4), [4, 3]],
    [
      "none that is older than one that is too large",
      { runs: 100, bytes: 9 * kilobyte },
      [100, 20 * kilobyte, 4 * kilobyte],
      [3]
    ],
    ["the newest, however large", { runs: 100, bytes: kilobyte }, [100, 8 * kilobyte], [2]],
    ["the newest, whatever is asked for", { runs: 0, bytes: megabyte }, [100, 100], [2]]
  ])("keeps %s", ([, keep, sizes, seconds]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* provideNew(left(sizes), folderThatKeeps(keep)),
        Array.map(seconds, (second) => idAt(second))
      )
    })
  )

  it.effect("is pruned though another program removes some of the files first", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      yield* Effect.forEach([1, 2, 3], (second) => records.save(begun(idAt(second))))
      const listing = through(
        (fs) => ({
          readDirectory: (at) =>
            Effect.map(fs.readDirectory(at), (names) => [...names, `${idAt(0)}.json`, `${idAt(9)}.json`])
        }),
        { runs: 3, bytes: megabyte }
      )
      yield* provideNew(
        Effect.flatMap(RunRecords.RunRecords, ({ prune }) => prune),
        listing
      )
      assert.sameMembers(yield* files, [`${idAt(2)}.json`, `${idAt(3)}.json`])
    })
  )

  it.effect("is pruned by each run that is recorded", () =>
    Effect.gen(function* () {
      const recorded = Effect.replicateEffect(recordOf(Stream.empty), 4)
      const ids = Effect.flatMap(RunRecords.RunRecords, (records) => records.recent(100))
      assert.lengthOf(
        yield* provideNew(Effect.andThen(recorded, ids), folderThatKeeps({ runs: 2, bytes: megabyte })),
        2
      )
    })
  )
})

// The time of a file is the computer's, not the test's.
layer(folderThatKeeps({ runs: 1, bytes: 1 }), { excludeTestServices: true })("pruning", (it) => {
  it.effect("removes what a killed program did not finish writing, but no file of someone else", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const now = yield* DateTime.now
      const age = Effect.fnUntraced(function* (name: string, minutes: number) {
        const then = DateTime.toDateUtc(DateTime.subtract(now, { minutes }))
        yield* writeFile(name, "")
        yield* fs.utimes(yield* pathOf(name), then, then)
      })
      const abandoned = [`.${idAt(1)}.json.tmp`, ".run-records.key-0011aabb.tmp"]
      const theirs = [".notes.tmp", ".key-0011aabb.tmp", ".run-records.key.tmp", "notes.txt", `${idAt(2)}.tmp`]
      const beingWritten = [`.${idAt(3)}.json.tmp`, ".run-records.key-2233ccdd.tmp"]
      yield* Effect.forEach([...abandoned, ...theirs], (name) => age(name, 61))
      yield* Effect.forEach(beingWritten, (name) => age(name, 59))
      yield* (yield* RunRecords.RunRecords).prune
      assert.sameMembers(yield* files, [...theirs, ...beingWritten])
    })
  )
})
